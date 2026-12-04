"""Rooms: a stage and the people who joined it, each room with its own queue and stage settings.

Whoever creates a room is its host: that screen plays the music and publishes its state. Others
join with the room's 6 digit code and get a bearer token. Roles:
  host    the stage; everything an admin can do, plus rename, new code and ending the room
  admin   remote for the stage (play, pause, next, seek, vocals, volume, background), manages the
          queue, people and the room's stage settings
  member  adds songs to the queue and removes their own
The first person to join a room is admin, everyone after a member; host and admins change roles.

Rooms, members (token hashes only) and queues live in SQLite and survive a restart. The stage
state and the WebSocket connections live in memory. A room nobody used for 24 hours (no request,
no open connection) is removed together with its queue; the library is shared and stays.

Brute force: a code has 1'000'000 values. Wrong codes are limited per client address and, because
an address can be faked behind a proxy, also across all clients together:
  per address   5 wrong codes per 5 minutes
  all clients  30 wrong codes per 10 minutes
That allows at most about 180 guesses an hour. With 10 open rooms, guessing one of them within
6 hours succeeds with a probability of roughly 1 %. A new code makes earlier guesses worthless.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import re
import secrets
import time
from collections import OrderedDict, deque
from typing import Any

from fastapi import WebSocket

from . import config, db

log = logging.getLogger("encore.rooms")

CODE_DIGITS = 6
MAX_MEMBERS = 60
MAX_ROOMS = 100
NAME_MAX = 24
ROOM_NAME_MAX = 40
IDLE_SECONDS = 24 * 3600  # a room nobody used this long is removed
TOUCH_EVERY = 60  # write last_active at most this often per room
STATE_MAX_BYTES = 4096

ROLES = ("host", "admin", "member")
BACKGROUNDS = tuple(config.BACKGROUNDS)


class RateLimiter:
    """Sliding window: at most `limit` hits per `window` seconds for each key."""

    def __init__(self, limit: int, window: float, max_keys: int = 20000) -> None:
        self.limit, self.window, self.max_keys = limit, window, max_keys
        self.hits: OrderedDict[str, deque[float]] = OrderedDict()

    def _trim(self, key: str, now: float) -> deque[float]:
        q = self.hits.get(key)
        if q is None:
            q = self.hits[key] = deque()
            while len(self.hits) > self.max_keys:  # forget the oldest keys, never the window logic
                self.hits.popitem(last=False)
        while q and q[0] <= now - self.window:
            q.popleft()
        return q

    def wait(self, key: str) -> float:
        """Seconds until the next hit is allowed, 0 if it is allowed now."""
        now = time.monotonic()
        q = self._trim(key, now)
        if len(q) < self.limit:
            return 0.0
        return max(0.0, q[0] + self.window - now)

    def hit(self, key: str) -> None:
        now = time.monotonic()
        self._trim(key, now).append(now)
        self.hits.move_to_end(key)

    def take(self, key: str) -> float:
        """Count a hit if allowed; returns the wait (0 = counted and allowed)."""
        w = self.wait(key)
        if not w:
            self.hit(key)
        return w


# ---- helpers -------------------------------------------------------------------------

def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_token() -> str:
    return secrets.token_urlsafe(32)


def new_code() -> str:
    while True:
        code = f"{secrets.randbelow(10 ** CODE_DIGITS):0{CODE_DIGITS}d}"
        if not db.room_by_code(code):
            return code


def clean_name(raw: str, limit: int = NAME_MAX) -> str:
    name = re.sub(r"[\x00-\x1f\x7f]", "", raw or "")
    return re.sub(r"\s+", " ", name).strip()[:limit]


def is_admin(role: str) -> bool:
    return role in ("host", "admin")


def room_settings(room: dict[str, Any]) -> dict[str, Any]:
    try:
        data = json.loads(room.get("settings") or "{}")
    except json.JSONDecodeError:
        data = {}
    return data if isinstance(data, dict) else {}


# ---- connections ---------------------------------------------------------------------------

class Conn:
    """One WebSocket with its own send queue, so a slow phone never blocks the others."""

    def __init__(self, ws: WebSocket, member: dict[str, Any]) -> None:
        self.ws = ws
        self.member_id: str = member["id"]
        self.role: str = member["role"]
        self.queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue(maxsize=200)
        self.task = asyncio.create_task(self._pump())

    @property
    def is_host(self) -> bool:
        return self.role == "host"

    async def _pump(self) -> None:
        try:
            while (msg := await self.queue.get()) is not None:
                await self.ws.send_json(msg)
        except Exception:  # noqa: BLE001 - socket gone
            pass

    def send(self, msg: dict[str, Any]) -> None:
        try:
            self.queue.put_nowait(msg)
        except asyncio.QueueFull:
            pass  # a client this far behind gets the next state update anyway

    async def close(self, code: int = 1000) -> None:
        """Send what is queued (e.g. "ended"), then close."""
        self.send_close()
        try:
            await asyncio.wait_for(asyncio.shield(self.task), 2)
        except Exception:  # noqa: BLE001
            self.task.cancel()
        try:
            await self.ws.close(code)
        except Exception:  # noqa: BLE001
            pass

    def send_close(self) -> None:
        try:
            self.queue.put_nowait(None)
        except asyncio.QueueFull:
            self.task.cancel()


class Live:
    """The in-memory part of a room: open connections and the stage's last state."""

    def __init__(self) -> None:
        self.conns: set[Conn] = set()
        self.state: dict[str, Any] = {}

    @property
    def host_online(self) -> bool:
        return any(c.is_host for c in self.conns)

    def online_ids(self) -> set[str]:
        return {c.member_id for c in self.conns}


class Manager:
    def __init__(self) -> None:
        self.live: dict[str, Live] = {}
        self.touched: dict[str, float] = {}
        self.join_ip = RateLimiter(5, 300)
        self.join_all = RateLimiter(30, 600)
        self.create_ip = RateLimiter(10, 3600)
        self.search = RateLimiter(20, 60)
        self.add = RateLimiter(12, 300)
        self.retry = RateLimiter(10, 300)
        self.cmd = RateLimiter(40, 10)

    # ---- state ----
    def get_live(self, room_id: str) -> Live:
        live = self.live.get(room_id)
        if live is None:
            live = self.live[room_id] = Live()
        return live

    def touch(self, room_id: str, force: bool = False) -> None:
        now = time.time()
        if force or now - self.touched.get(room_id, 0) >= TOUCH_EVERY:
            self.touched[room_id] = now
            db.update_room(room_id, last_active=now)

    def members(self, room_id: str) -> list[dict[str, Any]]:
        online = self.get_live(room_id).online_ids()
        return [public_member(m, m["id"] in online) for m in db.list_members(room_id)]

    def info(self, room: dict[str, Any]) -> dict[str, Any]:
        """What host and admins see of a room."""
        live = self.get_live(room["id"])
        last = max(room["last_active"], self.touched.get(room["id"], 0))
        return {
            "id": room["id"], "name": room["name"], "code": room["code"], "created_at": room["created_at"],
            "last_active": last, "expires_at": last + IDLE_SECONDS, "host_online": live.host_online,
            "members": self.members(room["id"]), "settings": room_settings(room),
            "join_locked_for": math.ceil(self.join_all.wait("all")),
        }

    def stage_message(self, room_id: str) -> dict[str, Any]:
        live = self.get_live(room_id)
        return {"type": "state", "state": live.state, "host_online": live.host_online}

    # ---- messages ----
    def send(self, room_id: str, msg: dict[str, Any], to: str = "all") -> None:
        """to: all | host | admins | guests (everyone but the host) | a member id"""
        live = self.live.get(room_id)
        if not live:
            return
        for c in list(live.conns):
            if (to == "all" or (to == "host" and c.is_host) or (to == "admins" and is_admin(c.role))
                    or (to == "guests" and not c.is_host) or to == c.member_id):
                c.send(msg)

    def members_changed(self, room_id: str) -> None:
        self.send(room_id, {"type": "members", "members": self.members(room_id)}, "admins")

    def room_changed(self, room_id: str) -> None:
        """Name, code or settings changed: everyone loads the room again."""
        self.send(room_id, {"type": "room"})

    def queue_changed(self, room_id: str) -> None:
        self.touch(room_id)
        self.send(room_id, {"type": "queue"})

    def role_changed(self, room_id: str, member: dict[str, Any]) -> None:
        live = self.live.get(room_id)
        if live:
            for c in live.conns:
                if c.member_id == member["id"]:
                    c.role = member["role"]
                    c.send({"type": "role", "member": public_member(member, True)})
        self.members_changed(room_id)

    # ---- ending ----
    async def disconnect(self, room_id: str, member_id: str | None, reason: str) -> None:
        """Tell connections why they end and close them (member_id None: everyone in the room)."""
        live = self.live.get(room_id)
        if not live:
            return
        conns = [c for c in live.conns if member_id is None or c.member_id == member_id]
        for c in conns:
            live.conns.discard(c)
            c.send({"type": "ended", "reason": reason})
        await asyncio.gather(*(c.close(4000) for c in conns))

    async def end(self, room_id: str, reason: str) -> None:
        db.delete_room(room_id)
        await self.disconnect(room_id, None, reason)
        self.live.pop(room_id, None)
        self.touched.pop(room_id, None)
        log.info("room %s ended (%s)", room_id, reason)

    async def sweep(self) -> None:
        """Remove rooms nobody used for a day. An open connection counts as use."""
        for room_id in db.idle_rooms(time.time() - IDLE_SECONDS):
            live = self.live.get(room_id)
            if live and live.conns:
                self.touch(room_id, force=True)
            else:
                await self.end(room_id, "expired")

    # ---- join limits ----
    def join_wait(self, ip: str) -> float:
        return max(self.join_ip.wait(ip), self.join_all.wait("all"))

    def join_failed(self, ip: str) -> None:
        self.join_ip.hit(ip)
        self.join_all.hit("all")
        if self.join_all.wait("all"):
            log.warning("joining rooms paused: too many wrong codes from all clients")


manager = Manager()


def public_member(m: dict[str, Any], online: bool) -> dict[str, Any]:
    return {"id": m["id"], "name": m["name"], "role": m["role"], "joined_at": m["joined_at"], "online": online}


async def sweeper() -> None:
    while True:
        try:
            await manager.sweep()
        except Exception:  # noqa: BLE001
            log.exception("room cleanup failed")
        await asyncio.sleep(300)


# ---- commands from admins -------------------------------------------------------------

def clean_command(msg: dict[str, Any]) -> dict[str, Any] | None:
    """Only known actions with values in range get through to the stage."""
    action = msg.get("action")
    value = msg.get("value")
    if action in ("toggle", "play", "pause", "next", "restart"):
        return {"action": action}
    if action in ("seek", "skip"):
        if isinstance(value, (int, float)) and math.isfinite(value) and abs(value) <= 24 * 3600:
            return {"action": action, "value": float(value)}
        return None
    if action in ("vocals", "volume"):
        if isinstance(value, (int, float)) and math.isfinite(value):
            return {"action": action, "value": min(1.0, max(0.0, float(value)))}
        return None
    if action == "background" and value in BACKGROUNDS:
        return {"action": action, "value": value}
    return None


def clean_state(state: Any) -> dict[str, Any]:
    """The host's state is passed on as is, but only as a small plain object."""
    if not isinstance(state, dict):
        return {}
    try:
        if len(json.dumps(state)) > STATE_MAX_BYTES:
            return {}
    except (TypeError, ValueError):
        return {}
    return state


async def serve(ws: WebSocket) -> None:
    """WebSocket /api/room/ws. The first message must be {"type": "hello", "token": ...}."""
    await ws.accept()
    try:
        hello = await asyncio.wait_for(ws.receive_json(), timeout=10)
    except Exception:  # noqa: BLE001
        await ws.close(4400)
        return
    token = hello.get("token") if isinstance(hello, dict) else None
    member = db.member_by_token(token_hash(token)) if isinstance(token, str) and token else None
    room = db.get_room(member["room_id"]) if member else None
    if not member or not room:
        await ws.send_json({"type": "ended", "reason": "unauthorized"})
        await ws.close(4401)
        return

    room_id = room["id"]
    live = manager.get_live(room_id)
    conn = Conn(ws, member)
    live.conns.add(conn)
    manager.touch(room_id)
    conn.send({"type": "welcome", "member": public_member(member, True)})
    if conn.is_host:
        manager.send(room_id, manager.stage_message(room_id), "guests")
    else:
        conn.send(manager.stage_message(room_id))
    manager.members_changed(room_id)

    try:
        while True:
            msg = await ws.receive_json()
            if not isinstance(msg, dict) or conn not in live.conns:
                if conn not in live.conns:
                    break  # removed from the room meanwhile
                continue
            kind = msg.get("type")
            if kind == "ping":
                manager.touch(room_id)
                conn.send({"type": "pong"})
            elif kind == "state" and conn.is_host:
                live.state = clean_state(msg.get("state"))
                manager.touch(room_id)
                manager.send(room_id, manager.stage_message(room_id), "guests")
            elif kind == "cmd" and not conn.is_host:
                current = db.get_member(conn.member_id)
                if not current:
                    break
                if manager.cmd.take(conn.member_id):
                    conn.send({"type": "error", "code": "slow_down"})
                    continue
                if not is_admin(current["role"]):
                    conn.send({"type": "error", "code": "admins_only"})
                    continue
                cmd = clean_command(msg)
                if not cmd:
                    continue
                if not live.host_online:
                    conn.send({"type": "error", "code": "stage_offline"})
                    continue
                manager.touch(room_id)
                manager.send(room_id, {"type": "cmd", **cmd, "by": current["name"]}, "host")
    except Exception:  # noqa: BLE001 - disconnect or bad JSON
        pass
    finally:
        conn.send_close()
        live.conns.discard(conn)
        if manager.live.get(room_id) is live:
            if conn.is_host and not live.host_online and live.state:
                live.state = {**live.state, "playing": False}  # a closed or reloaded stage has stopped the music
            if conn.is_host:
                manager.send(room_id, manager.stage_message(room_id), "guests")
            manager.members_changed(room_id)
