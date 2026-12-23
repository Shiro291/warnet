"""Admin authentication and user management endpoints."""
from __future__ import annotations

import logging
import secrets
import time

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..database import SessionLocal, get_db
from ..deps import get_current_user, require_admin
from ..errors import AppError
from ..models import Member, MemberMutasi, OWNER_ROLES, ROLE_DEVELOPER, ROLE_MEMBER, STAFF_ROLES, User, utcnow
from ..schemas import (
    ChangePasswordRequest,
    CreateUserRequest,
    LoginRequest,
    SetPasswordRequest,
)
from ..security import create_access_token, decode_token, hash_password, verify_password
from ..serializers import user_to_dict
from ..services import audit as audit_service
from ..services import fonnte as fonnte_service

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
    ident = payload.username.strip()
    ident_lower = ident.lower()
    wa_norm = fonnte_service.normalize_whatsapp(ident)
    filters = [func.lower(User.username) == ident_lower]
    if wa_norm:
        filters.append(User.whatsapp == wa_norm)
        filters.append(func.lower(User.username) == wa_norm.lower())
    # Also allow members to log in with their MBR-XXXXXX code
    if ident.upper().startswith("MBR-"):
        mbr = (await db.scalars(select(Member).where(func.upper(Member.kode) == ident.upper()).limit(1))).first()
        if mbr is not None:
            filters.append(User.member_id == mbr.id)

    user = (await db.scalars(select(User).where(or_(*filters)).limit(1))).first()
    if user is None or not user.is_active or not verify_password(payload.password, user.password_hash):
        _record_failure(ip)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Wrong username or password.")
    if user.owner_id:
        owner = await db.get(User, user.owner_id)
        if owner is not None and not owner.is_active:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Akses pemilik rental ini sedang ditutup oleh developer.")

    user.last_login_at = utcnow()
    await db.commit()
    # First-run password files are cleaned up after the matching account logs in
    if user.role in OWNER_ROLES and user.role != ROLE_DEVELOPER:
        password_file = settings.data_dir / "initial-admin-password.txt"
        if password_file.exists():
            password_file.unlink(missing_ok=True)
    if user.role == ROLE_DEVELOPER:
        dev_file = settings.data_dir / "initial-dev-password.txt"
        if dev_file.exists():
            dev_file.unlink(missing_ok=True)
    return {"access_token": create_access_token(user), "token_type": "bearer", "user": user_to_dict(user)}


class MemberRegisterRequest(BaseModel):
    nama: str = Field(min_length=2, max_length=128)
    whatsapp: str = Field(min_length=8, max_length=32)
    password: str = Field(min_length=6, max_length=128)
    email: str | None = Field(default=None, max_length=128)
    branch_id: int | None = None


@router.post("/register-member", status_code=status.HTTP_201_CREATED)
async def register_member(
    payload: MemberRegisterRequest, request: Request, db: AsyncSession = Depends(get_db)
) -> dict:
    """Free public customer member signup using a valid WhatsApp number."""
    wa = fonnte_service.normalize_whatsapp(payload.whatsapp)
    if not wa:
        raise AppError(422, "invalid_whatsapp", "Masukkan nomor WhatsApp yang valid (contoh: 081234567890).")
    existing_user = (
        await db.scalars(select(User).where(or_(User.username == wa, User.whatsapp == wa)).limit(1))
    ).first()
    if existing_user is not None:
        raise AppError(409, "whatsapp_taken", "Nomor WhatsApp ini sudah terdaftar. Silakan masuk.")

    kode = f"MBR-{secrets.token_hex(3).upper()}"
    while (await db.scalars(select(Member.id).where(Member.kode == kode).limit(1))).first() is not None:
        kode = f"MBR-{secrets.token_hex(3).upper()}"

    member = Member(
        kode=kode,
        nama=payload.nama.strip(),
        hp=wa,
        email=payload.email,
        tier="Reguler",
        discount_pct=0,
        saldo=0,
        saved_minutes=0,
    )
    db.add(member)
    await db.flush()
    user = User(
        username=wa,
        full_name=payload.nama.strip(),
        whatsapp=wa,
        role=ROLE_MEMBER,
        branch_id=payload.branch_id,
        member_id=member.id,
        password_hash=hash_password(payload.password),
        is_active=True,
    )
    db.add(user)
    await db.flush()
    db.add(MemberMutasi(
        member_id=member.id,
        jenis="daftar",
        jumlah=0,
        saldo_akhir=0,
        keterangan="Pendaftaran member gratis via web",
        created_by=wa,
    ))
    await audit_service.notify(
        db,
        category="member",
        severity="info",
        title=f"Member Baru: {member.nama}",
        body=f"Kode {member.kode} · WA {wa}",
        link_tab="members",
    )
    await db.commit()

    cafe = str(await audit_service.get_setting(db, "cafe_name", settings.cafe_name) or settings.cafe_name)
    wa_res = await fonnte_service.send_whatsapp(
        db,
        wa,
        f"Halo {member.nama}! Selamat datang di {cafe}.\n"
        f"Kode Member: *{member.kode}*\n"
        f"Login pakai nomor WA: {wa}\n"
        f"Tunjukkan QR Member di kasir untuk pakai sisa waktu / saldo Anda.",
    )
    return {
        "access_token": create_access_token(user),
        "token_type": "bearer",
        "user": user_to_dict(user),
        "member": {
            "id": member.id,
            "kode": member.kode,
            "nama": member.nama,
            "hp": member.hp,
            "saldo": member.saldo,
            "saved_minutes": member.saved_minutes,
            "tier": member.tier,
            "discount_pct": member.discount_pct,
        },
        "whatsapp_notification": wa_res,
    }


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
    if payload.role == ROLE_DEVELOPER and admin.role != ROLE_DEVELOPER:
        raise AppError(403, "forbidden", "Only developer can create developer accounts.")
    wa = fonnte_service.normalize_whatsapp(payload.whatsapp) if payload.whatsapp else None
    user = User(
        username=payload.username,
        full_name=payload.full_name,
        role=payload.role,
        whatsapp=wa,
        branch_id=payload.branch_id,
        owner_id=admin.id if payload.role not in OWNER_ROLES else None,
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
        if user is None or not user.is_active or user.role not in STAFF_ROLES:
            return None
        if user.owner_id:
            owner = await db.get(User, user.owner_id)
            if owner is not None and not owner.is_active:
                return None
        return user
