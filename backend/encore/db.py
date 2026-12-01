"""SQLite storage. One short-lived connection per operation keeps it thread safe."""

from __future__ import annotations

import sqlite3
import time
from contextlib import contextmanager
from typing import Any, Iterator

from . import config

SCHEMA = """
CREATE TABLE IF NOT EXISTS songs (
    id              TEXT PRIMARY KEY,          -- YouTube video id of the audio source
    title           TEXT NOT NULL,
    artist          TEXT NOT NULL DEFAULT '',
    album           TEXT NOT NULL DEFAULT '',
    duration        REAL NOT NULL DEFAULT 0,
    thumbnail       TEXT NOT NULL DEFAULT '',  -- remote URL, cover.jpg is cached locally
    status          TEXT NOT NULL DEFAULT 'queued', -- queued|downloading|separating|finishing|ready|error
    stage           TEXT NOT NULL DEFAULT '',
    progress        REAL NOT NULL DEFAULT 0,   -- 0..1 overall
    error           TEXT NOT NULL DEFAULT '',
    model           TEXT NOT NULL DEFAULT '',
    lyrics          TEXT NOT NULL DEFAULT '',  -- LRC (synced) or plain text
    lyrics_synced   INTEGER NOT NULL DEFAULT 0,
    lyrics_source   TEXT NOT NULL DEFAULT '',
    lyrics_offset   REAL NOT NULL DEFAULT 0,   -- seconds, added to every timestamp
    video_id        TEXT NOT NULL DEFAULT '',  -- music video used as background
    has_video       INTEGER NOT NULL DEFAULT 0,
    has_cover       INTEGER NOT NULL DEFAULT 0,
    play_count      INTEGER NOT NULL DEFAULT 0,
    last_played_at  REAL,
    created_at      REAL NOT NULL,
    updated_at      REAL NOT NULL
);

-- A room: one stage (the host) and the people who joined it with the code. Rooms share the
-- library, everything else (queue, stage settings, members) belongs to one room.
CREATE TABLE IF NOT EXISTS rooms (
    id          TEXT PRIMARY KEY,
    code        TEXT NOT NULL UNIQUE,          -- 6 digit join code
    name        TEXT NOT NULL DEFAULT '',
    settings    TEXT NOT NULL DEFAULT '{}',    -- JSON, stage settings that override the global ones
    had_guests  INTEGER NOT NULL DEFAULT 0,    -- the first person to join becomes admin
    created_at  REAL NOT NULL,
    last_active REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
    id          TEXT PRIMARY KEY,
    room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    role        TEXT NOT NULL,                 -- host | admin | member
    token_hash  TEXT NOT NULL UNIQUE,          -- sha256 of the bearer token
    joined_at   REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS members_room ON members(room_id);

CREATE TABLE IF NOT EXISTS queue (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    song_id     TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    singer      TEXT NOT NULL DEFAULT '',
    added_by    TEXT NOT NULL DEFAULT '',      -- member id
    position    REAL NOT NULL,
    created_at  REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS queue_room ON queue(room_id);
"""

SONG_FIELDS = {
    "title", "artist", "album", "duration", "thumbnail", "status", "stage", "progress", "error",
    "model", "lyrics", "lyrics_synced", "lyrics_source", "lyrics_offset", "video_id", "has_video",
    "has_cover", "play_count", "last_played_at",
}


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(config.DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init() -> None:
    with connect() as c:
        c.execute("PRAGMA journal_mode = WAL")
        # Before rooms there was one global queue; it has no room to belong to.
        cols = [r["name"] for r in c.execute("PRAGMA table_info(queue)")]
        if cols and "room_id" not in cols:
            c.execute("DROP TABLE queue")
        c.executescript(SCHEMA)
        # Jobs that were running when the container stopped get picked up again.
        c.execute(
            "UPDATE songs SET status='queued', stage='', progress=0 "
            "WHERE status IN ('downloading','separating','finishing')"
        )
        # A word-timing job on a ready song does not survive a restart either.
        c.execute("UPDATE songs SET stage='' WHERE status='ready' AND stage!=''")


def _row(r: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(r) if r else None


def get_song(song_id: str) -> dict[str, Any] | None:
    with connect() as c:
        return _row(c.execute("SELECT * FROM songs WHERE id=?", (song_id,)).fetchone())


def list_songs() -> list[dict[str, Any]]:
    with connect() as c:
        rows = c.execute(
            "SELECT id,title,artist,album,duration,thumbnail,status,stage,progress,error,model,"
            "lyrics_synced,lyrics_source,has_video,has_cover,play_count,last_played_at,created_at "
            "FROM songs ORDER BY created_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]


def statuses(ids: list[str]) -> dict[str, str]:
    if not ids:
        return {}
    with connect() as c:
        q = ",".join("?" * len(ids))
        return {r["id"]: r["status"] for r in c.execute(f"SELECT id,status FROM songs WHERE id IN ({q})", ids)}


def insert_song(song: dict[str, Any]) -> None:
    now = time.time()
    with connect() as c:
        c.execute(
            "INSERT INTO songs (id,title,artist,album,duration,thumbnail,status,created_at,updated_at) "
            "VALUES (?,?,?,?,?,?,'queued',?,?)",
            (song["id"], song["title"], song.get("artist", ""), song.get("album", ""),
             float(song.get("duration") or 0), song.get("thumbnail", ""), now, now),
        )


def update_song(song_id: str, **fields: Any) -> None:
    fields = {k: v for k, v in fields.items() if k in SONG_FIELDS}
    if not fields:
        return
    fields["updated_at"] = time.time()
    cols = ",".join(f"{k}=?" for k in fields)
    with connect() as c:
        c.execute(f"UPDATE songs SET {cols} WHERE id=?", (*fields.values(), song_id))


def delete_song(song_id: str) -> None:
    with connect() as c:
        c.execute("DELETE FROM songs WHERE id=?", (song_id,))


def next_queued_song() -> dict[str, Any] | None:
    with connect() as c:
        return _row(c.execute(
            "SELECT * FROM songs WHERE status='queued' ORDER BY created_at ASC LIMIT 1"
        ).fetchone())


def mark_played(song_id: str) -> None:
    with connect() as c:
        c.execute(
            "UPDATE songs SET play_count=play_count+1, last_played_at=? WHERE id=?",
            (time.time(), song_id),
        )


# ---- rooms ---------------------------------------------------------------------

def create_room(room_id: str, code: str, name: str) -> None:
    now = time.time()
    with connect() as c:
        c.execute("INSERT INTO rooms (id,code,name,created_at,last_active) VALUES (?,?,?,?,?)",
                  (room_id, code, name, now, now))


def get_room(room_id: str) -> dict[str, Any] | None:
    with connect() as c:
        return _row(c.execute("SELECT * FROM rooms WHERE id=?", (room_id,)).fetchone())


def room_by_code(code: str) -> dict[str, Any] | None:
    with connect() as c:
        return _row(c.execute("SELECT * FROM rooms WHERE code=?", (code,)).fetchone())


def list_rooms() -> list[dict[str, Any]]:
    with connect() as c:
        return [dict(r) for r in c.execute("SELECT * FROM rooms ORDER BY created_at DESC")]


def count_rooms() -> int:
    with connect() as c:
        return int(c.execute("SELECT COUNT(*) FROM rooms").fetchone()[0])


ROOM_FIELDS = {"code", "name", "settings", "had_guests", "last_active"}


def update_room(room_id: str, **fields: Any) -> None:
    fields = {k: v for k, v in fields.items() if k in ROOM_FIELDS}
    if not fields:
        return
    cols = ",".join(f"{k}=?" for k in fields)
    with connect() as c:
        c.execute(f"UPDATE rooms SET {cols} WHERE id=?", (*fields.values(), room_id))


def delete_room(room_id: str) -> None:
    with connect() as c:
        c.execute("DELETE FROM rooms WHERE id=?", (room_id,))


def idle_rooms(before: float) -> list[str]:
    with connect() as c:
        return [r["id"] for r in c.execute("SELECT id FROM rooms WHERE last_active < ?", (before,))]


def add_member(member_id: str, room_id: str, name: str, role: str, token_hash: str) -> None:
    with connect() as c:
        c.execute("INSERT INTO members (id,room_id,name,role,token_hash,joined_at) VALUES (?,?,?,?,?,?)",
                  (member_id, room_id, name, role, token_hash, time.time()))


def member_by_token(token_hash: str) -> dict[str, Any] | None:
    with connect() as c:
        return _row(c.execute("SELECT * FROM members WHERE token_hash=?", (token_hash,)).fetchone())


def get_member(member_id: str) -> dict[str, Any] | None:
    with connect() as c:
        return _row(c.execute("SELECT * FROM members WHERE id=?", (member_id,)).fetchone())


def list_members(room_id: str) -> list[dict[str, Any]]:
    with connect() as c:
        return [dict(r) for r in c.execute(
            "SELECT * FROM members WHERE room_id=? ORDER BY joined_at ASC", (room_id,))]


def update_member(member_id: str, **fields: Any) -> None:
    fields = {k: v for k, v in fields.items() if k in ("name", "role", "token_hash")}
    if not fields:
        return
    cols = ",".join(f"{k}=?" for k in fields)
    with connect() as c:
        c.execute(f"UPDATE members SET {cols} WHERE id=?", (*fields.values(), member_id))


def delete_member(member_id: str) -> None:
    with connect() as c:
        c.execute("DELETE FROM members WHERE id=?", (member_id,))


# ---- room queues ---------------------------------------------------------------

def list_queue(room_id: str) -> list[dict[str, Any]]:
    with connect() as c:
        rows = c.execute(
            "SELECT q.id, q.song_id, q.singer, q.added_by, q.position, s.title, s.artist, s.thumbnail, "
            "s.status, s.stage, s.progress, s.has_cover, s.duration "
            "FROM queue q JOIN songs s ON s.id=q.song_id WHERE q.room_id=? ORDER BY q.position ASC, q.id ASC",
            (room_id,),
        ).fetchall()
        return [dict(r) for r in rows]


def queue_lengths() -> dict[str, int]:
    with connect() as c:
        return {r[0]: r[1] for r in c.execute("SELECT room_id, COUNT(*) FROM queue GROUP BY room_id")}


def get_queue_entry(room_id: str, entry_id: int) -> dict[str, Any] | None:
    with connect() as c:
        return _row(c.execute("SELECT * FROM queue WHERE id=? AND room_id=?", (entry_id, room_id)).fetchone())


def add_to_queue(room_id: str, song_id: str, singer: str, added_by: str = "") -> int:
    with connect() as c:
        pos = c.execute("SELECT COALESCE(MAX(position),0)+1 FROM queue WHERE room_id=?", (room_id,)).fetchone()[0]
        cur = c.execute(
            "INSERT INTO queue (room_id,song_id,singer,added_by,position,created_at) VALUES (?,?,?,?,?,?)",
            (room_id, song_id, singer, added_by, pos, time.time()),
        )
        return int(cur.lastrowid)


def remove_from_queue(room_id: str, entry_id: int) -> bool:
    with connect() as c:
        return c.execute("DELETE FROM queue WHERE id=? AND room_id=?", (entry_id, room_id)).rowcount > 0


def reorder_queue(room_id: str, ids: list[int]) -> None:
    with connect() as c:
        for i, entry_id in enumerate(ids):
            c.execute("UPDATE queue SET position=? WHERE id=? AND room_id=?", (i + 1, entry_id, room_id))


def clear_queue(room_id: str) -> None:
    with connect() as c:
        c.execute("DELETE FROM queue WHERE room_id=?", (room_id,))
