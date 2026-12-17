"""Admin authentication helpers: password hashing (PBKDF2-HMAC-SHA256) and JWT."""
from __future__ import annotations

import hashlib
import hmac
import logging
import os
import secrets
import time
from pathlib import Path

import jwt

from .config import settings
from .models import User

log = logging.getLogger("warnet.security")

PBKDF2_ITERATIONS = 600_000


# --- passwords ---------------------------------------------------------------
def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str | None) -> bool:
    try:
        algorithm, iterations, salt_hex, digest_hex = stored.split("$")
    except (AttributeError, ValueError):
        return False
    if algorithm != "pbkdf2_sha256":
        return False
    computed = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), int(iterations)
    )
    return hmac.compare_digest(computed.hex(), digest_hex)


# --- tokens ------------------------------------------------------------------
def _signing_secret() -> str:
    if settings.jwt_secret:
        return settings.jwt_secret
    key_file = settings.data_dir / "secret.key"
    if key_file.exists():
        return key_file.read_text(encoding="utf-8").strip()
    secret = secrets.token_urlsafe(48)
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    fd = os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(secret)
    log.info("Generated new token signing key: %s", key_file)
    return secret


def create_access_token(user: User) -> str:
    now = int(time.time())
    payload = {
        "sub": str(user.id),
        "username": user.username,
        "role": user.role,
        "iat": now,
        "exp": now + settings.access_token_minutes * 60,
        "iss": "warnet-server",
    }
    return jwt.encode(payload, _signing_secret(), algorithm="HS256")


def decode_token(token: str) -> dict:
    """Return the payload or raise jwt.PyJWTError (expired / tampered / wrong key)."""
    return jwt.decode(
        token,
        _signing_secret(),
        algorithms=["HS256"],
        options={"require": ["exp", "sub", "iat"]},
    )
