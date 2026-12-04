"""Encore HTTP API + static web app.

Access: everything below /api needs either a room token (people in a room, see rooms.py) or an
admin session (/admin, see auth.py), except status, health, the cover proxy, creating a room
and joining one. Errors carry {"detail": {"code": ..., "message": ...}}; the web app translates
the code.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import math
import mimetypes
import re
import secrets
import shutil
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse

import requests

import yt_dlp
from fastapi import FastAPI, HTTPException, Request, UploadFile, WebSocket
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from . import __version__, align, auth, config, db, lyrics, rooms, ytm
from .worker import song_dir, worker

# Slim images may lack /etc/mime.types; stems in .m4a should not be served as octet-stream.
mimetypes.add_type("audio/mp4", ".m4a")

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("encore")

THUMB_HOSTS = ("googleusercontent.com", "ytimg.com", "ggpht.com")
THUMB_DIR = config.CONFIG_DIR / "cache" / "thumbs"

MEDIA_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".mp4", ".webm", ".mov"}


@asynccontextmanager
async def lifespan(_: FastAPI):
    config.ensure_dirs()
    config.load()
    db.init()
    worker.start()
    sweeper = asyncio.create_task(rooms.sweeper())
    log.info("Encore %s, library=%s config=%s", __version__, config.LIBRARY_DIR, config.CONFIG_DIR)
    if not auth.configured():
        log.warning("No admin password set yet: the first visit to Encore asks for one")
    yield
    sweeper.cancel()
    worker.stop()


app = FastAPI(title="Encore", version=__version__, lifespan=lifespan)


# ---- errors ------------------------------------------------------------------

def fail(status: int, code: str, message: str, headers: dict[str, str] | None = None, **extra: Any) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message, **extra}, headers=headers)


def too_many(wait: float, code: str, what: str) -> HTTPException:
    secs = max(1, math.ceil(wait))
    when = f"{secs} s" if secs < 90 else f"{math.ceil(secs / 60)} min"
    return fail(429, code, f"{what} Try again in {when}.", headers={"Retry-After": str(secs)}, wait=secs)


# ---- who is asking -----------------------------------------------------------

@dataclass
class Ctx:
    room: dict[str, Any]
    member: dict[str, Any]

    @property
    def room_id(self) -> str:
        return self.room["id"]

    @property
    def is_admin(self) -> bool:
        return rooms.is_admin(self.member["role"])

    @property
    def is_host(self) -> bool:
        return self.member["role"] == "host"


def _bearer(request: Request) -> str:
    h = request.headers.get("authorization", "")
    return h[7:].strip() if h.lower().startswith("bearer ") else ""


def _is_superadmin(request: Request) -> bool:
    token = _bearer(request)
    return token.count(".") == 2 and auth.verify(token)


def require_superadmin(request: Request) -> None:
    if not _is_superadmin(request):
        raise fail(401, "admin_required", "Sign in to /admin first")


def _ctx(request: Request) -> Ctx | None:
    token = _bearer(request)
    if not token or token.count(".") == 2:
        return None
    member = db.member_by_token(rooms.token_hash(token))
    room = db.get_room(member["room_id"]) if member else None
    if not member or not room:
        return None
    rooms.manager.touch(room["id"])
    return Ctx(room, member)


def member(request: Request) -> Ctx:
    ctx = _ctx(request)
    if not ctx:
        raise fail(401, "not_in_room", "This room no longer exists or you were removed from it")
    return ctx


def room_admin(request: Request) -> Ctx:
    ctx = member(request)
    if not ctx.is_admin:
        raise fail(403, "admins_only", "Only room admins can do that")
    return ctx


def host(request: Request) -> Ctx:
    ctx = member(request)
    if not ctx.is_host:
        raise fail(403, "host_only", "Only the host can do that")
    return ctx


def member_or_superadmin(request: Request) -> Ctx | None:
    """People in a room and the admin may read the library; returns the room context if any."""
    if _is_superadmin(request):
        return None
    return member(request)


def _ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


# ---- helpers -----------------------------------------------------------------

def thumb_url(url: str, size: int | None = None) -> str:
    """Route remote cover art through /api/thumb so browsers only talk to Encore."""
    if not url:
        return ""
    if size:
        url = ytm.big_thumb(url, size)
    return f"/api/thumb?u={quote(url, safe='')}"


def _public(song: dict[str, Any]) -> dict[str, Any]:
    sid = song["id"]
    out = {k: v for k, v in song.items() if k != "lyrics"}
    out["cover"] = f"/media/{sid}/cover.jpg" if song.get("has_cover") else thumb_url(song.get("thumbnail", ""), 600)
    if song.get("status") == "ready":
        folder = song_dir(sid)
        files = {n: config.stem_file(folder, n) for n in config.STEM_NAMES}
        if all(files.values()):
            out["stems"] = {n: f"/media/{sid}/{f.name}" for n, f in files.items()}
        out["video"] = f"/media/{sid}/video.mp4" if song.get("has_video") else None
    return out


def _require(song_id: str) -> dict[str, Any]:
    song = db.get_song(song_id)
    if not song:
        raise fail(404, "song_not_found", "Song not found")
    return song


# ---- status ------------------------------------------------------------------

@app.get("/api/status")
async def status():
    """Public: what the start screen needs to know."""
    return {
        "version": __version__,
        "configured": auth.configured(),
        "env_password": bool(auth.env_password()),
        "room_creation": config.get()["room_creation"],
    }


@app.get("/api/health")
async def health():
    return {"ok": True}


# ---- search & library --------------------------------------------------------

@app.get("/api/search")
async def search(q: str, request: Request, limit: int = 20):
    ctx = member_or_superadmin(request)
    if ctx and not ctx.is_host and (wait := rooms.manager.search.take(ctx.member["id"])):
        raise too_many(wait, "too_many_searches", "Too many searches.")
    q = q.strip()
    if not q:
        return []
    vid = ytm.parse_video_id(q) if ("/" in q or len(q) == 11) else None
    try:
        if vid:
            results = [await run_in_threadpool(ytm.song_metadata, vid)]
        else:
            results = await run_in_threadpool(ytm.search, q, min(limit, 40))
    except Exception as exc:
        raise fail(502, "search_failed", f"YouTube Music search failed: {exc}") from exc
    known = db.statuses([r["id"] for r in results])
    for r in results:
        r["status"] = known.get(r["id"])
        r["thumb"] = thumb_url(r["thumbnail"], 240)
    return results


@app.get("/api/thumb")
async def thumb(u: str):
    host_name = urlparse(u).hostname or ""
    if urlparse(u).scheme != "https" or not host_name.endswith(THUMB_HOSTS):
        raise fail(400, "bad_image_host", "unsupported image host")
    THUMB_DIR.mkdir(parents=True, exist_ok=True)
    path = THUMB_DIR / (hashlib.sha1(u.encode()).hexdigest() + ".jpg")
    if not path.exists():
        def fetch() -> bytes:
            r = requests.get(u, timeout=15)
            r.raise_for_status()
            return r.content
        try:
            data = await run_in_threadpool(fetch)
        except requests.RequestException as exc:
            raise fail(502, "image_failed", "image fetch failed") from exc
        path.write_bytes(data)
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=604800"})


class AddSong(BaseModel):
    id: str | None = None
    url: str | None = None
    title: str | None = None
    artist: str | None = None
    album: str | None = None
    duration: float | None = None
    thumbnail: str | None = None
    singer: str | None = None  # also put it in the room's queue


async def _ensure_song(body: AddSong) -> dict[str, Any]:
    """Add the song to the library (download + separation start in the background)."""
    raw = body.id or body.url or ""
    vid = ytm.parse_video_id(raw)  # also guarantees a safe folder name
    if not vid:
        raise fail(400, "bad_song_id", "need a YouTube video id or URL")
    existing = db.get_song(vid)
    if not existing:
        if body.title:
            meta = {"id": vid, "title": body.title[:300], "artist": (body.artist or "")[:300],
                    "album": (body.album or "")[:300], "duration": body.duration or 0,
                    "thumbnail": body.thumbnail or ""}
        else:
            try:
                meta = await run_in_threadpool(ytm.song_metadata, vid)
            except Exception as exc:
                raise fail(502, "metadata_failed", f"could not load metadata: {exc}") from exc
        db.insert_song(meta)
        worker.poke()
    elif existing["status"] == "error":
        db.update_song(vid, status="queued", progress=0, error="")
        worker.poke()
    return db.get_song(vid) or {}


@app.post("/api/songs")
async def add_song(body: AddSong, request: Request):
    ctx = member_or_superadmin(request)
    song = await _ensure_song(body)
    if ctx and body.singer is not None:
        db.add_to_queue(ctx.room_id, song["id"], rooms.clean_name(body.singer), ctx.member["id"])
        rooms.manager.queue_changed(ctx.room_id)
    return _public(song)


@app.get("/api/songs")
async def list_songs(request: Request):
    member_or_superadmin(request)
    return [_public(s) for s in db.list_songs()]


def _song_detail(song_id: str) -> dict[str, Any]:
    song = _require(song_id)
    out = _public(song)
    timing = align.load_timing(song_dir(song_id), song["lyrics"])
    lines, synced = align.apply_timing(lyrics.parse(song["lyrics"], bool(song["lyrics_synced"])), timing)
    out["lyrics"] = lines
    out["lyrics_synced"] = int(synced)
    out["lyrics_raw"] = song["lyrics"]
    out["lyrics_raw_synced"] = song["lyrics_synced"]
    out["lyrics_timing"] = (
        {"mode": timing["mode"], "aligned": timing.get("aligned", 0), "total": timing.get("total", 0),
         "offset": timing.get("offset", 0)} if timing else None
    )
    return out


@app.get("/api/songs/{song_id}")
async def get_song(song_id: str, request: Request):
    member_or_superadmin(request)
    return _song_detail(song_id)


@app.post("/api/songs/{song_id}/played")
async def played(song_id: str, request: Request):
    member(request)
    _require(song_id)
    db.mark_played(song_id)
    return {"ok": True}


@app.post("/api/songs/{song_id}/retry")
async def retry_song(song_id: str, request: Request):
    """Anyone in a room may try a failed song again. It continues where it failed: a source that
    was downloaded is kept (the admin's "Download again" fetches it anew)."""
    ctx = member_or_superadmin(request)
    if ctx and not ctx.is_host and (wait := rooms.manager.retry.take(ctx.member["id"])):
        raise too_many(wait, "too_many_retries", "Too many retries.")
    song = _require(song_id)
    if song["status"] != "error":
        raise fail(409, "not_failed", "This song did not fail")
    db.update_song(song_id, status="queued", stage="", progress=0, error="")
    worker.poke()
    log.info("song %s queued again after a failure", song_id)
    for room_id in list(rooms.manager.live):
        rooms.manager.send(room_id, {"type": "queue"})
    return _public(db.get_song(song_id) or song)


# ---- library management: admin only -------------------------------------------------

def _realign(song_id: str) -> None:
    song = db.get_song(song_id)
    if song and song["status"] == "ready" and song["lyrics"] and config.get().get("align_lyrics", True):
        worker.queue_align(song_id)


class PatchSong(BaseModel):
    title: str | None = None
    artist: str | None = None
    lyrics_offset: float | None = None


@app.patch("/api/songs/{song_id}")
async def patch_song(song_id: str, body: PatchSong, request: Request):
    require_superadmin(request)
    _require(song_id)
    db.update_song(song_id, **body.model_dump(exclude_none=True))
    return _song_detail(song_id)


@app.delete("/api/songs/{song_id}")
async def delete_song(song_id: str, request: Request):
    require_superadmin(request)
    _require(song_id)
    worker.cancel(song_id)
    db.delete_song(song_id)
    shutil.rmtree(song_dir(song_id), ignore_errors=True)
    for room_id in rooms.manager.live:
        rooms.manager.queue_changed(room_id)
    return {"ok": True}


class Reprocess(BaseModel):
    model: str | None = None
    redownload: bool = False


@app.post("/api/songs/{song_id}/reprocess")
async def reprocess(song_id: str, body: Reprocess, request: Request):
    require_superadmin(request)
    _require(song_id)
    if worker.current == song_id:
        raise fail(409, "song_busy", "song is being processed right now")
    folder = song_dir(song_id)
    if body.redownload:
        for p in folder.glob("source.*"):
            p.unlink(missing_ok=True)
    # Removing the stems forces a new separation with the current model.
    for name in config.STEM_NAMES:
        while (stem := config.stem_file(folder, name)) is not None:
            stem.unlink(missing_ok=True)
    if body.model:
        if body.model not in config.MODELS:
            raise fail(400, "unknown_model", "unknown model")
        config.update({"model": body.model})
    db.update_song(song_id, status="queued", stage="", progress=0, error="")
    worker.poke()
    return _public(db.get_song(song_id))


class SetLyrics(BaseModel):
    text: str


@app.put("/api/songs/{song_id}/lyrics")
async def set_lyrics(song_id: str, body: SetLyrics, request: Request):
    require_superadmin(request)
    _require(song_id)
    text = body.text.strip()
    synced = bool(re.search(r"^\s*\[\d+:\d+", text, re.M))
    db.update_song(song_id, lyrics=text, lyrics_synced=int(synced), lyrics_source="manual" if text else "")
    _realign(song_id)
    return _song_detail(song_id)


@app.post("/api/songs/{song_id}/lyrics/refetch")
async def refetch_lyrics(song_id: str, request: Request):
    require_superadmin(request)
    song = _require(song_id)
    text, synced, source = await run_in_threadpool(lyrics.fetch, song)
    if text:
        db.update_song(song_id, lyrics=text, lyrics_synced=int(synced), lyrics_source=source)
        _realign(song_id)
    return _song_detail(song_id)


@app.post("/api/songs/{song_id}/lyrics/align")
async def align_lyrics(song_id: str, request: Request):
    require_superadmin(request)
    song = _require(song_id)
    if song["status"] != "ready":
        raise fail(409, "song_not_ready", "the song is not ready yet")
    if not song["lyrics"]:
        raise fail(400, "no_lyrics", "the song has no lyrics")
    worker.queue_align(song_id)
    return _public(db.get_song(song_id))


@app.post("/api/lyrics/align")
async def align_all(request: Request):
    """Queue word timing for every ready song that has lyrics but no (current) timing."""
    require_superadmin(request)
    n = 0
    for s in db.list_songs():
        if s["status"] != "ready":
            continue
        full = db.get_song(s["id"]) or {}
        if full.get("lyrics") and not align.load_timing(song_dir(s["id"]), full["lyrics"]):
            worker.queue_align(s["id"])
            n += 1
    return {"queued": n}


# ---- rooms: create and join --------------------------------------------------------------

class CreateRoom(BaseModel):
    name: str = ""
    password: str = ""  # the room password, when the admin requires one


@app.post("/api/rooms")
async def create_room(body: CreateRoom, request: Request):
    ip = _ip(request)
    if not _is_superadmin(request):
        if not auth.configured():
            raise fail(409, "not_configured", "Set the admin password first")
        mode = config.get()["room_creation"]
        if mode == "off":
            raise fail(403, "rooms_closed", "Creating rooms is turned off. Ask the admin.")
        if wait := rooms.manager.create_ip.wait(ip):
            raise too_many(wait, "too_many_rooms_created", "Too many new rooms.")
        if mode == "password" and not auth.check_room_password(body.password):
            rooms.manager.create_ip.hit(ip)
            await asyncio.sleep(0.6)
            raise fail(403, "wrong_room_password", "Wrong room password")
        rooms.manager.create_ip.hit(ip)
    if db.count_rooms() >= rooms.MAX_ROOMS:
        raise fail(409, "too_many_rooms", "There are too many rooms. Ask the admin to end some.")
    room_id = secrets.token_hex(8)
    db.create_room(room_id, rooms.new_code(), rooms.clean_name(body.name, rooms.ROOM_NAME_MAX))
    token = rooms.new_token()
    member_id = secrets.token_hex(6)
    db.add_member(member_id, room_id, "Host", "host", rooms.token_hash(token))
    log.info("room %s created", room_id)
    room = db.get_room(room_id)
    return {"token": token, "member": rooms.public_member(db.get_member(member_id), False),
            "room": rooms.manager.info(room)}


class JoinRoom(BaseModel):
    code: str
    name: str


@app.post("/api/rooms/join")
async def join_room(body: JoinRoom, request: Request):
    ip = _ip(request)
    wait = rooms.manager.join_wait(ip)
    if wait:
        raise too_many(wait, "too_many_codes", "Too many wrong codes.")
    code = re.sub(r"\D", "", body.code)
    room = db.room_by_code(code) if len(code) == rooms.CODE_DIGITS else None
    if not room or not hmac.compare_digest(code, room["code"]):
        rooms.manager.join_failed(ip)
        await asyncio.sleep(0.6)  # makes scripted guessing slower still
        raise fail(403, "wrong_code", "This code does not match a room")
    name = rooms.clean_name(body.name)
    if not name:
        raise fail(400, "name_missing", "Please enter your name")
    if len(db.list_members(room["id"])) >= rooms.MAX_MEMBERS:
        raise fail(409, "room_full", "This room is full")
    role = "member" if room["had_guests"] else "admin"
    token = rooms.new_token()
    member_id = secrets.token_hex(6)
    db.add_member(member_id, room["id"], name, role, rooms.token_hash(token))
    db.update_room(room["id"], had_guests=1)
    rooms.manager.touch(room["id"], force=True)
    rooms.manager.members_changed(room["id"])
    log.info("someone joined room %s as %s", room["id"], role)
    return {"token": token, "member": rooms.public_member(db.get_member(member_id), False),
            "room": {"id": room["id"], "name": room["name"]}}


# ---- rooms: inside a room --------------------------------------------------------------------

def _room_view(ctx: Ctx) -> dict[str, Any]:
    room = db.get_room(ctx.room_id) or ctx.room
    live = rooms.manager.get_live(ctx.room_id)
    view = rooms.manager.info(room) if ctx.is_admin else {"id": room["id"], "name": room["name"]}
    return {"room": view, "member": rooms.public_member(ctx.member, True), "state": live.state,
            "host_online": live.host_online}


@app.get("/api/room")
async def room_get(request: Request):
    return _room_view(member(request))


class RoomPatch(BaseModel):
    name: str


@app.patch("/api/room")
async def room_rename(body: RoomPatch, request: Request):
    ctx = host(request)
    db.update_room(ctx.room_id, name=rooms.clean_name(body.name, rooms.ROOM_NAME_MAX))
    rooms.manager.room_changed(ctx.room_id)
    return _room_view(ctx)


@app.post("/api/room/code")
async def room_new_code(request: Request):
    ctx = host(request)
    db.update_room(ctx.room_id, code=rooms.new_code())
    rooms.manager.room_changed(ctx.room_id)
    return _room_view(ctx)


@app.delete("/api/room")
async def room_end(request: Request):
    ctx = host(request)
    await rooms.manager.end(ctx.room_id, "ended")
    return {"ok": True}


@app.post("/api/room/leave")
async def room_leave(request: Request):
    ctx = member(request)
    if ctx.is_host:
        raise fail(400, "host_cannot_leave", "The host ends the room instead")
    db.delete_member(ctx.member["id"])
    await rooms.manager.disconnect(ctx.room_id, ctx.member["id"], "left")
    rooms.manager.members_changed(ctx.room_id)
    return {"ok": True}


class SetRole(BaseModel):
    role: str


def _other_member(room_id: str, member_id: str) -> dict[str, Any]:
    m = db.get_member(member_id)
    if not m or m["room_id"] != room_id:
        raise fail(404, "member_not_found", "This person is not in the room")
    if m["role"] == "host":
        raise fail(400, "is_host", "The host cannot be changed")
    return m


async def _set_role(room_id: str, member_id: str, role: str) -> None:
    m = _other_member(room_id, member_id)
    if role not in ("admin", "member"):
        raise fail(400, "bad_role", "role must be admin or member")
    db.update_member(m["id"], role=role)
    rooms.manager.role_changed(room_id, {**m, "role": role})


async def _remove_member(room_id: str, member_id: str) -> None:
    m = _other_member(room_id, member_id)
    db.delete_member(m["id"])
    await rooms.manager.disconnect(room_id, m["id"], "removed")
    rooms.manager.members_changed(room_id)


@app.put("/api/room/members/{member_id}")
async def room_set_role(member_id: str, body: SetRole, request: Request):
    ctx = room_admin(request)
    await _set_role(ctx.room_id, member_id, body.role)
    return _room_view(ctx)


@app.delete("/api/room/members/{member_id}")
async def room_remove_member(member_id: str, request: Request):
    ctx = room_admin(request)
    if member_id == ctx.member["id"]:
        raise fail(400, "use_leave", "Leave the room instead")
    await _remove_member(ctx.room_id, member_id)
    return _room_view(ctx)


def _room_config(room: dict[str, Any]) -> dict[str, Any]:
    overrides = rooms.room_settings(room)
    return {"settings": config.for_room(overrides), "overrides": overrides, "room_keys": list(config.ROOM_KEYS),
            "models": config.MODELS, "backgrounds": config.BACKGROUNDS}


@app.get("/api/room/config")
async def room_config(request: Request):
    ctx = member(request)
    return _room_config(ctx.room)


@app.put("/api/room/settings")
async def room_settings(patch: dict[str, Any], request: Request):
    ctx = room_admin(request)
    current = rooms.room_settings(db.get_room(ctx.room_id) or ctx.room)
    db.update_room(ctx.room_id, settings=json.dumps(config.clean_room_settings(patch, current)))
    rooms.manager.send(ctx.room_id, {"type": "settings"})
    return _room_config(db.get_room(ctx.room_id) or ctx.room)


# ---- rooms: the queue ----------------------------------------------------------------------------

def _queue_items(room_id: str, me: str = "") -> list[dict[str, Any]]:
    """The queue with covers, who added each entry (guest) and whether it was the caller (mine)."""
    members = {m["id"]: m for m in db.list_members(room_id)}
    items = db.list_queue(room_id)
    for it in items:
        it["cover"] = f"/media/{it['song_id']}/cover.jpg" if it.get("has_cover") else thumb_url(it.get("thumbnail", ""), 240)
        added_by = it.pop("added_by", "")
        adder = members.get(added_by)
        it["guest"] = adder["name"] if adder and adder["role"] != "host" else None
        it["mine"] = bool(me) and added_by == me
    return items


@app.get("/api/room/queue")
async def queue_get(request: Request):
    ctx = member(request)
    return _queue_items(ctx.room_id, ctx.member["id"])


class QueueAdd(AddSong):
    pass


@app.post("/api/room/queue")
async def queue_add(body: QueueAdd, request: Request):
    ctx = member(request)
    if not ctx.is_admin and (wait := rooms.manager.add.take(ctx.member["id"])):
        raise too_many(wait, "too_many_adds", "You added a lot of songs.")
    song = await _ensure_song(body)
    singer = rooms.clean_name(body.singer or "")
    if not singer and not ctx.is_host:
        singer = ctx.member["name"]
    entry = db.add_to_queue(ctx.room_id, song["id"], singer, ctx.member["id"])
    rooms.manager.queue_changed(ctx.room_id)
    return {"id": entry, "song": _public(song)}


@app.delete("/api/room/queue/{entry_id}")
async def queue_remove(entry_id: int, request: Request):
    ctx = member(request)
    entry = db.get_queue_entry(ctx.room_id, entry_id)
    if not entry:
        return {"ok": True}
    if not ctx.is_admin and entry["added_by"] != ctx.member["id"]:
        raise fail(403, "not_your_song", "You can only remove songs you added")
    db.remove_from_queue(ctx.room_id, entry_id)
    rooms.manager.queue_changed(ctx.room_id)
    return {"ok": True}


class QueueOrder(BaseModel):
    ids: list[int]


@app.put("/api/room/queue/order")
async def queue_order(body: QueueOrder, request: Request):
    ctx = room_admin(request)
    db.reorder_queue(ctx.room_id, body.ids)
    rooms.manager.queue_changed(ctx.room_id)
    return {"ok": True}


@app.delete("/api/room/queue")
async def queue_clear(request: Request):
    ctx = room_admin(request)
    db.clear_queue(ctx.room_id)
    rooms.manager.queue_changed(ctx.room_id)
    return {"ok": True}


@app.websocket("/api/room/ws")
async def room_socket(ws: WebSocket):
    await rooms.serve(ws)


# ---- admin: sign in --------------------------------------------------------------------------------

admin_login_ip = rooms.RateLimiter(5, 300)
admin_login_all = rooms.RateLimiter(20, 600)


class Password(BaseModel):
    password: str


@app.post("/api/admin/setup")
async def admin_setup(body: Password):
    if auth.configured():
        raise fail(409, "already_configured", "An admin password is already set")
    if not auth.valid_password(body.password):
        raise fail(400, "password_short", f"Use at least {auth.MIN_LENGTH} characters", min=auth.MIN_LENGTH)
    auth.set_password(body.password)
    log.info("admin password set")
    return {"token": auth.issue()}


@app.post("/api/admin/login")
async def admin_login(body: Password, request: Request):
    ip = _ip(request)
    if wait := max(admin_login_ip.wait(ip), admin_login_all.wait("all")):
        raise too_many(wait, "too_many_logins", "Too many wrong passwords.")
    if not auth.configured():
        raise fail(409, "not_configured", "Set the admin password first")
    if not auth.check_password(body.password):
        admin_login_ip.hit(ip)
        admin_login_all.hit("all")
        await asyncio.sleep(0.6)
        raise fail(403, "wrong_password", "Wrong password")
    return {"token": auth.issue()}


@app.get("/api/admin/check")
async def admin_check(request: Request):
    require_superadmin(request)
    return {"ok": True, "env_password": bool(auth.env_password())}


class ChangePassword(BaseModel):
    current: str
    password: str


@app.put("/api/admin/password")
async def admin_password(body: ChangePassword, request: Request):
    require_superadmin(request)
    if auth.env_password():
        raise fail(409, "env_password", "The password comes from ENCORE_ADMIN_PASSWORD")
    if not auth.check_password(body.current):
        await asyncio.sleep(0.6)
        raise fail(403, "wrong_password", "Wrong password")
    if not auth.valid_password(body.password):
        raise fail(400, "password_short", f"Use at least {auth.MIN_LENGTH} characters", min=auth.MIN_LENGTH)
    auth.set_password(body.password)
    return {"token": auth.issue()}


# ---- admin: settings, backgrounds, system ---------------------------------------------------------------

def _admin_config() -> dict[str, Any]:
    return {"settings": config.get(), "models": config.MODELS, "backgrounds": config.BACKGROUNDS,
            "room_password": auth.has_room_password(), "room_keys": list(config.ROOM_KEYS)}


@app.get("/api/admin/config")
async def admin_config(request: Request):
    require_superadmin(request)
    return _admin_config()


@app.put("/api/admin/config")
async def admin_put_config(patch: dict[str, Any], request: Request):
    require_superadmin(request)
    config.update(patch)
    for room_id in list(rooms.manager.live):
        rooms.manager.send(room_id, {"type": "settings"})
    return _admin_config()


class RoomPassword(BaseModel):
    password: str | None = None


@app.put("/api/admin/room-password")
async def admin_room_password(body: RoomPassword, request: Request):
    require_superadmin(request)
    if body.password and not (4 <= len(body.password) <= auth.MAX_LENGTH):
        raise fail(400, "password_short", "Use at least 4 characters", min=4)
    auth.set_room_password(body.password or None)
    return _admin_config()


@app.get("/api/backgrounds")
async def list_backgrounds(request: Request):
    member_or_superadmin(request)
    files = sorted(p for p in config.BACKGROUNDS_DIR.iterdir() if p.suffix.lower() in MEDIA_TYPES)
    return [{"name": p.name, "url": f"/backgrounds/{p.name}",
             "kind": "video" if p.suffix.lower() in {".mp4", ".webm", ".mov"} else "image"} for p in files]


@app.post("/api/backgrounds")
async def upload_background(file: UploadFile, request: Request):
    require_superadmin(request)
    name = Path(file.filename or "background").name
    name = re.sub(r"[^A-Za-z0-9._-]", "_", name)
    if Path(name).suffix.lower() not in MEDIA_TYPES:
        raise fail(400, "bad_media", "only images (jpg, png, webp, gif) and videos (mp4, webm, mov)")
    dest = config.BACKGROUNDS_DIR / name
    with dest.open("wb") as f:
        shutil.copyfileobj(file.file, f)
    config.update({"custom_background": name})
    return {"name": name, "url": f"/backgrounds/{name}"}


@app.delete("/api/backgrounds/{name}")
async def delete_background(name: str, request: Request):
    require_superadmin(request)
    p = (config.BACKGROUNDS_DIR / Path(name).name)
    p.unlink(missing_ok=True)
    if config.get().get("custom_background") == p.name:
        config.update({"custom_background": ""})
    return {"ok": True}


@app.get("/api/admin/system")
async def system(request: Request):
    require_superadmin(request)
    from .worker import resolve_device

    used = shutil.disk_usage(config.LIBRARY_DIR)
    size = sum(f.stat().st_size for f in config.LIBRARY_DIR.rglob("*") if f.is_file())
    return {
        "version": __version__,
        "yt_dlp": yt_dlp.version.__version__,
        "device": resolve_device(config.get()["device"]),
        "library_bytes": size,
        "disk_free_bytes": used.free,
        "cookies": config.COOKIES_PATH.exists(),
        "processing": worker.current,
        "env_password": bool(auth.env_password()),
    }


# ---- admin: rooms ---------------------------------------------------------------------------------

def _admin_room(room: dict[str, Any], lengths: dict[str, int] | None = None) -> dict[str, Any]:
    info = rooms.manager.info(room)
    state = rooms.manager.get_live(room["id"]).state
    song = state.get("song") if isinstance(state, dict) else None
    info["queue_length"] = (lengths if lengths is not None else db.queue_lengths()).get(room["id"], 0)
    info["now_playing"] = (
        {"title": song.get("title", ""), "artist": song.get("artist", ""), "singer": state.get("singer", ""),
         "playing": bool(state.get("playing"))}
        if isinstance(song, dict) and info["host_online"] else None
    )
    return info


def _admin_get_room(room_id: str) -> dict[str, Any]:
    room = db.get_room(room_id)
    if not room:
        raise fail(404, "room_not_found", "This room no longer exists")
    return room


@app.get("/api/admin/rooms")
async def admin_rooms(request: Request):
    require_superadmin(request)
    lengths = db.queue_lengths()
    return [_admin_room(r, lengths) for r in db.list_rooms()]


@app.get("/api/admin/rooms/{room_id}")
async def admin_room(room_id: str, request: Request):
    require_superadmin(request)
    room = _admin_get_room(room_id)
    return {**_admin_room(room), "queue": _queue_items(room_id)}


@app.patch("/api/admin/rooms/{room_id}")
async def admin_room_rename(room_id: str, body: RoomPatch, request: Request):
    require_superadmin(request)
    _admin_get_room(room_id)
    db.update_room(room_id, name=rooms.clean_name(body.name, rooms.ROOM_NAME_MAX))
    rooms.manager.room_changed(room_id)
    return await admin_room(room_id, request)


@app.post("/api/admin/rooms/{room_id}/code")
async def admin_room_code(room_id: str, request: Request):
    require_superadmin(request)
    _admin_get_room(room_id)
    db.update_room(room_id, code=rooms.new_code())
    rooms.manager.room_changed(room_id)
    return await admin_room(room_id, request)


@app.delete("/api/admin/rooms/{room_id}")
async def admin_room_end(room_id: str, request: Request):
    require_superadmin(request)
    _admin_get_room(room_id)
    await rooms.manager.end(room_id, "ended-by-admin")
    return {"ok": True}


@app.put("/api/admin/rooms/{room_id}/members/{member_id}")
async def admin_room_role(room_id: str, member_id: str, body: SetRole, request: Request):
    require_superadmin(request)
    _admin_get_room(room_id)
    await _set_role(room_id, member_id, body.role)
    return await admin_room(room_id, request)


@app.delete("/api/admin/rooms/{room_id}/members/{member_id}")
async def admin_room_kick(room_id: str, member_id: str, request: Request):
    require_superadmin(request)
    _admin_get_room(room_id)
    await _remove_member(room_id, member_id)
    return await admin_room(room_id, request)


@app.delete("/api/admin/rooms/{room_id}/queue")
async def admin_room_clear(room_id: str, request: Request):
    require_superadmin(request)
    _admin_get_room(room_id)
    db.clear_queue(room_id)
    rooms.manager.queue_changed(room_id)
    return await admin_room(room_id, request)


@app.delete("/api/admin/rooms/{room_id}/queue/{entry_id}")
async def admin_room_dequeue(room_id: str, entry_id: int, request: Request):
    require_superadmin(request)
    _admin_get_room(room_id)
    db.remove_from_queue(room_id, entry_id)
    rooms.manager.queue_changed(room_id)
    return await admin_room(room_id, request)


@app.post("/api/admin/rooms/{room_id}/host")
async def admin_room_take_over(room_id: str, request: Request):
    """Make this browser the room's stage, e.g. when the old screen lost its session."""
    require_superadmin(request)
    _admin_get_room(room_id)
    hosts = [m for m in db.list_members(room_id) if m["role"] == "host"]
    token = rooms.new_token()
    if hosts:
        host_member = hosts[0]
        db.update_member(host_member["id"], token_hash=rooms.token_hash(token))
        await rooms.manager.disconnect(room_id, host_member["id"], "host-moved")
    else:
        host_member = {"id": secrets.token_hex(6)}
        db.add_member(host_member["id"], room_id, "Host", "host", rooms.token_hash(token))
    rooms.manager.touch(room_id, force=True)
    room = db.get_room(room_id)
    return {"token": token, "member": rooms.public_member(db.get_member(host_member["id"]), False),
            "room": rooms.manager.info(room)}


# ---- static files ------------------------------------------------------------

config.ensure_dirs()
app.mount("/media", StaticFiles(directory=config.LIBRARY_DIR), name="media")
app.mount("/backgrounds", StaticFiles(directory=config.BACKGROUNDS_DIR), name="backgrounds")

if (config.STATIC_DIR / "assets").exists():
    app.mount("/assets", StaticFiles(directory=config.STATIC_DIR / "assets"), name="assets")


# The service worker, manifest and index.html must never be served stale, or app updates get stuck.
NO_CACHE = {"Cache-Control": "no-cache"}
STATIC_TYPES = {".webmanifest": "application/manifest+json", ".js": "text/javascript", ".svg": "image/svg+xml"}


@app.exception_handler(404)
async def spa_fallback(request: Request, exc: Exception):
    path = request.url.path
    index = config.STATIC_DIR / "index.html"
    if not path.startswith(("/api/", "/media/", "/backgrounds/", "/assets/")) and index.exists():
        candidate = (config.STATIC_DIR / path.lstrip("/")).resolve()
        if candidate.is_file() and config.STATIC_DIR in candidate.parents:
            headers = NO_CACHE if candidate.name in ("sw.js", "manifest.webmanifest", "index.html") else None
            return FileResponse(candidate, media_type=STATIC_TYPES.get(candidate.suffix), headers=headers)
        return FileResponse(index, headers=NO_CACHE)
    detail = getattr(exc, "detail", "not found")
    return JSONResponse({"detail": detail}, status_code=404)
