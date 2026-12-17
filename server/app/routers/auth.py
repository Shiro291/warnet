"""Admin authentication and user management endpoints."""
from __future__ import annotations

import logging
import time

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..database import SessionLocal, get_db
from ..deps import get_current_user, require_admin
from ..errors import AppError
from ..models import User, utcnow
from ..schemas import (
    ChangePasswordRequest,
    CreateUserRequest,
    LoginRequest,
    SetPasswordRequest,
)
from ..security import create_access_token, decode_token, hash_password, verify_password
from ..serializers import user_to_dict

router = APIRouter(prefix="/auth", tags=["auth"])
log = logging.getLogger("warnet.auth")

# in-memory login throttle: ip -> list of failure timestamps (single server process)
_failures: dict[str, list[float]] = {}


def _too_many_failures(ip: str) -> bool:
    now = time.monotonic()
    recent = [t for t in _failures.get(ip, []) if now - t < settings.login_lockout_seconds]
    if recent:
        _failures[ip] = recent
    else:
        _failures.pop(ip, None)
    return len(recent) >= settings.login_max_failures


def _record_failure(ip: str) -> None:
    _failures.setdefault(ip, []).append(time.monotonic())


@router.post("/login")
async def login(payload: LoginRequest, request: Request, db: AsyncSession = Depends(get_db)) -> dict:
    ip = request.client.host if request.client else "?"
    if _too_many_failures(ip):
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            f"Too many failed sign-in attempts. Try again in {settings.login_lockout_seconds} s.",
        )
    user = (
        await db.scalars(select(User).where(func.lower(User.username) == payload.username.strip().lower()))
    ).first()
    if user is None or not user.is_active or not verify_password(payload.password, user.password_hash):
        _record_failure(ip)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Wrong username or password.")

    user.last_login_at = utcnow()
    await db.commit()
    # the generated first-run password is only needed until the first sign-in
    password_file = settings.data_dir / "initial-admin-password.txt"
    if password_file.exists():
        password_file.unlink(missing_ok=True)
    return {"access_token": create_access_token(user), "token_type": "bearer", "user": user_to_dict(user)}


@router.get("/me")
async def me(user: User = Depends(get_current_user)) -> dict:
    return user_to_dict(user)


@router.post("/change-password")
async def change_password(
    payload: ChangePasswordRequest, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict:
    if not verify_password(payload.current_password, user.password_hash):
        raise AppError(400, "wrong_password", "The current password is not correct.")
    user.password_hash = hash_password(payload.new_password)
    await db.commit()
    log.info("User %s changed the password", user.username)
    return {"status": "ok"}


# --- user management (administrators only) ------------------------------------
@router.get("/users")
async def list_users(admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)) -> dict:
    users = (await db.scalars(select(User).order_by(User.id))).all()
    return {"users": [user_to_dict(u) for u in users]}


@router.post("/users", status_code=status.HTTP_201_CREATED)
async def create_user(
    payload: CreateUserRequest, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
) -> dict:
    exists = (
        await db.scalars(select(User).where(func.lower(User.username) == payload.username.lower()).limit(1))
    ).first()
    if exists:
        raise AppError(409, "username_taken", f"Username '{payload.username}' already exists.")
    user = User(
        username=payload.username,
        full_name=payload.full_name,
        role=payload.role,
        password_hash=hash_password(payload.password),
    )
    db.add(user)
    await db.commit()
    log.info("Admin %s created user %s (%s)", admin.username, user.username, user.role)
    return {"user": user_to_dict(user)}


@router.post("/users/{user_id}/password", status_code=status.HTTP_204_NO_CONTENT)
async def set_user_password(
    user_id: int,
    payload: SetPasswordRequest,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> None:
    target = await db.get(User, user_id)
    if target is None:
        raise AppError(404, "user_not_found", "User does not exist.")
    target.password_hash = hash_password(payload.new_password)
    await db.commit()
    log.info("Admin %s reset the password of %s", admin.username, target.username)


async def get_ws_user(token: str) -> User | None:
    """Validate a token coming through a WebSocket query string (same rules as REST)."""
    import jwt

    try:
        payload = decode_token(token)
        user_id = int(payload["sub"])
    except (jwt.PyJWTError, KeyError, ValueError):
        return None
    async with SessionLocal() as db:
        user = await db.get(User, user_id)
        return user if user is not None and user.is_active else None
