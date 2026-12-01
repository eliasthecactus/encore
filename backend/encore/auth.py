"""The superadmin: one password that opens /admin.

The password comes from ENCORE_ADMIN_PASSWORD (it wins when set) or is chosen on the first visit
and stored as a scrypt hash in /config/admin.json. The same file holds the optional room password
(needed to create rooms when the admin requires it) and a random secret.

Admin sessions are signed tokens "<expiry>.<nonce>.<hmac>". The signing key is derived from the
secret and the current password, so changing or resetting the password signs everyone out.

`python -m encore.admin reset` removes the stored password; the next visit asks for a new one.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from typing import Any

from . import config

ADMIN_PATH = config.CONFIG_DIR / "admin.json"
ENV_KEY = "ENCORE_ADMIN_PASSWORD"
MIN_LENGTH = 8
MAX_LENGTH = 256
SESSION_SECONDS = 30 * 24 * 3600

_lock = threading.RLock()
_cache: tuple[int, dict[str, Any]] | None = None


# ---- storage ------------------------------------------------------------------------

def _read() -> dict[str, Any]:
    """admin.json, re-read when it changed on disk (the reset command runs in another process)."""
    global _cache
    try:
        mtime = ADMIN_PATH.stat().st_mtime_ns
    except FileNotFoundError:
        mtime = 0
    if _cache and _cache[0] == mtime:
        return dict(_cache[1])
    data: dict[str, Any] = {}
    if mtime:
        try:
            data = json.loads(ADMIN_PATH.read_text())
        except (OSError, json.JSONDecodeError):
            data = {}
    _cache = (mtime, data)
    return dict(data)


def _write(data: dict[str, Any]) -> None:
    global _cache
    ADMIN_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = ADMIN_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2))
    os.chmod(tmp, 0o600)
    # `docker exec` runs as root: keep the file owned by the user the app runs as.
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        st = ADMIN_PATH.parent.stat()
        os.chown(tmp, st.st_uid, st.st_gid)
    tmp.replace(ADMIN_PATH)
    _cache = None


def _with_secret(data: dict[str, Any]) -> dict[str, Any]:
    if not data.get("secret"):
        data["secret"] = secrets.token_hex(32)
        _write(data)
    return data


# ---- password hashing -------------------------------------------------------------------

def _scrypt(password: str, salt: bytes) -> str:
    return hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32).hex()


def make_hash(password: str) -> dict[str, str]:
    salt = secrets.token_bytes(16)
    return {"salt": salt.hex(), "hash": _scrypt(password, salt)}


def check_hash(password: str, stored: Any) -> bool:
    try:
        return hmac.compare_digest(_scrypt(password, bytes.fromhex(stored["salt"])), stored["hash"])
    except (KeyError, TypeError, ValueError):
        return False


def valid_password(password: str) -> bool:
    return MIN_LENGTH <= len(password) <= MAX_LENGTH


# ---- the admin password ---------------------------------------------------------------------

def env_password() -> str:
    return os.environ.get(ENV_KEY, "")


def configured() -> bool:
    return bool(env_password() or _read().get("password"))


def check_password(password: str) -> bool:
    if not password or len(password) > MAX_LENGTH:
        return False
    env = env_password()
    if env:
        return hmac.compare_digest(hashlib.sha256(password.encode()).digest(), hashlib.sha256(env.encode()).digest())
    return check_hash(password, _read().get("password"))


def set_password(password: str) -> None:
    with _lock:
        data = _read()
        data["password"] = make_hash(password)
        _write(_with_secret(data))


def reset() -> None:
    """Forget the stored admin password and sign everyone out. Room settings stay."""
    with _lock:
        data = _read()
        data.pop("password", None)
        data["secret"] = secrets.token_hex(32)
        _write(data)


# ---- sessions -------------------------------------------------------------------------------

def _key() -> bytes | None:
    with _lock:
        data = _read()
        env = env_password()
        fingerprint = hashlib.sha256(env.encode()).hexdigest() if env else (data.get("password") or {}).get("hash", "")
        if not fingerprint:
            return None
        data = _with_secret(data)
    return hmac.new(bytes.fromhex(data["secret"]), fingerprint.encode(), "sha256").digest()


def issue() -> str:
    key = _key()
    if not key:
        raise RuntimeError("no admin password set")
    body = f"{int(time.time()) + SESSION_SECONDS}.{secrets.token_hex(8)}"
    return f"{body}.{hmac.new(key, body.encode(), 'sha256').hexdigest()}"


def verify(token: str) -> bool:
    parts = (token or "").split(".")
    if len(parts) != 3 or not parts[0].isdigit() or int(parts[0]) < time.time():
        return False
    key = _key()
    if not key:
        return False
    good = hmac.new(key, f"{parts[0]}.{parts[1]}".encode(), "sha256").hexdigest()
    return hmac.compare_digest(good, parts[2])


# ---- room password (optional, set by the admin) -------------------------------------------------

def has_room_password() -> bool:
    return bool(_read().get("room_password"))


def check_room_password(password: str) -> bool:
    return bool(password) and len(password) <= MAX_LENGTH and check_hash(password, _read().get("room_password"))


def set_room_password(password: str | None) -> None:
    with _lock:
        data = _read()
        if password:
            data["room_password"] = make_hash(password)
        else:
            data.pop("room_password", None)
        _write(data)
