"""Platform & RBAC router: Branding, Custom Logo, Fonnte WA, Branches, Owner Staff/Per-Cashier Report, Developer Panel."""
from __future__ import annotations

import base64
import secrets
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..database import get_db
from ..deps import require_developer, require_owner, require_staff
from ..errors import AppError
from ..models import (
    AuditLog,
    Branch,
    Expense,
    Member,
    OWNER_ROLES,
    PC,
    PosSale,
    ROLE_DEVELOPER,
    ROLE_MEMBER,
    ROLE_OWNER,
    SelfOrder,
    Shift,
    Transaction,
    User,
    utcnow,
)
from ..security import hash_password
from ..serializers import iso, user_to_dict
from ..services import audit as audit_service
from ..services import fonnte as fonnte_service
from ..services import gdrive as gdrive_service
from ..services import reports
from ..services.qris_dynamic import DEFAULT_QRIS_MERCHANT, DEFAULT_QRIS_NMID

router = APIRouter(tags=["platform"])

UPLOAD_DIR = settings.data_dir / "uploads"


def _branch_dict(b: Branch) -> dict[str, Any]:
    return {
        "id": b.id,
        "owner_id": b.owner_id,
        "kode": b.kode,
        "nama": b.nama,
        "alamat": b.alamat,
        "whatsapp": b.whatsapp,
        "is_active": b.is_active,
        "created_at": iso(b.created_at),
    }


# ---------- Public Branding (No secrets exposed!) ----------
@router.get("/platform/branding")
async def get_public_branding(db: AsyncSession = Depends(get_db)) -> dict:
    all_s = await audit_service.get_all_settings(db)
    branches = (await db.scalars(select(Branch).where(Branch.is_active.is_(True)).order_by(Branch.id))).all()
    return {
        "cafe_name": all_s.get("cafe_name") or settings.cafe_name,
        "tagline": all_s.get("tagline") or "PS Rental",
        "cafe_address": all_s.get("cafe_address") or "",
        "cafe_phone": all_s.get("cafe_phone") or "",
        "logo_url": all_s.get("logo_url") or "/static/logo.png",
        "primary_color": all_s.get("primary_color") or "#00d4ff",
        "accent_color": all_s.get("accent_color") or "#ff1fb3",
        "qris_merchant_name": all_s.get("qris_merchant_name") or DEFAULT_QRIS_MERCHANT,
        "qris_nmid": all_s.get("qris_nmid") or DEFAULT_QRIS_NMID,
        "public_url": all_s.get("public_url") or "",
        "branches": [_branch_dict(b) for b in branches],
    }


class BrandingUpdateRequest(BaseModel):
    cafe_name: str | None = Field(default=None, min_length=1, max_length=128)
    tagline: str | None = Field(default=None, max_length=128)
    cafe_address: str | None = Field(default=None, max_length=255)
    cafe_phone: str | None = Field(default=None, max_length=64)
    logo_url: str | None = Field(default=None, max_length=1000)
    primary_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    accent_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    qris_merchant_name: str | None = Field(default=None, max_length=128)
    qris_nmid: str | None = Field(default=None, max_length=64)
    qris_static_payload: str | None = Field(default=None, max_length=1024)
    public_url: str | None = Field(default=None, max_length=255)
    running_text: str | None = Field(default=None, max_length=500)
    fonnte_enabled: bool | None = None
    fonnte_token: str | None = Field(default=None, max_length=256)


@router.put("/platform/branding")
async def update_branding(
    payload: BrandingUpdateRequest,
    owner: User = Depends(require_owner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    updates = payload.model_dump(exclude_unset=True, exclude_none=True)
    if "fonnte_token" in updates and updates["fonnte_token"] == "********":
        updates.pop("fonnte_token")
    await audit_service.set_settings(db, updates)
    await audit_service.record_audit(
        db, actor=owner.username, action="branding_updated", target=updates.get("cafe_name") or "settings"
    )
    await db.commit()
    return await get_public_branding(db)


class LogoUploadRequest(BaseModel):
    data_url: str = Field(min_length=20, max_length=3_000_000)


@router.post("/platform/logo")
async def upload_logo(
    payload: LogoUploadRequest,
    owner: User = Depends(require_owner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Upload a custom store logo (PNG/JPEG/WebP data URL, max ~2 MB)."""
    raw = payload.data_url.strip()
    if not raw.startswith("data:image/") or ";base64," not in raw:
        raise AppError(422, "invalid_image", "Format gambar harus PNG/JPG/WebP.")
    header, b64 = raw.split(";base64,", 1)
    mime = header[5:].lower()
    ext = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}.get(mime)
    if not ext:
        raise AppError(422, "unsupported_image", "Hanya mendukung PNG, JPEG, atau WebP.")
    try:
        blob = base64.b64decode(b64, validate=True)
    except Exception:
        raise AppError(422, "invalid_base64", "Data gambar tidak valid.")
    if len(blob) > 2 * 1024 * 1024:
        raise AppError(422, "image_too_large", "Ukuran logo maksimal 2 MB.")
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"brand-logo.{ext}"
    for old in ("brand-logo.png", "brand-logo.jpg", "brand-logo.webp"):
        p = UPLOAD_DIR / old
        if p.exists() and old != filename:
            p.unlink(missing_ok=True)
    (UPLOAD_DIR / filename).write_bytes(blob)
    logo_url = f"/api/platform/logo-file?v={int(utcnow().timestamp())}"
    await audit_service.set_settings(db, {"logo_url": logo_url})
    await db.commit()
    return {"logo_url": logo_url}


@router.get("/platform/logo-file")
async def get_uploaded_logo() -> Response:
    for ext, mime in (("png", "image/png"), ("jpg", "image/jpeg"), ("webp", "image/webp")):
        p = UPLOAD_DIR / f"brand-logo.{ext}"
        if p.exists():
            return Response(content=p.read_bytes(), media_type=mime, headers={"Cache-Control": "public, max-age=3600"})
    raise AppError(404, "no_logo", "Custom logo not uploaded.")


# ---------- Fonnte WA Test ----------
class FonnteTestRequest(BaseModel):
    whatsapp: str = Field(min_length=8, max_length=32)
    message: str | None = Field(default=None, max_length=500)


@router.post("/platform/fonnte/test")
async def test_fonnte(
    payload: FonnteTestRequest,
    owner: User = Depends(require_owner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    cafe = str(await audit_service.get_setting(db, "cafe_name", settings.cafe_name) or settings.cafe_name)
    msg = payload.message or f"Test pesan WhatsApp dari *{cafe}* berhasil terhubung via Fonnte!"
    return await fonnte_service.send_whatsapp(db, payload.whatsapp, msg, force=True)


@router.get("/platform/fonnte/status")
async def fonnte_status(owner: User = Depends(require_owner), db: AsyncSession = Depends(get_db)) -> dict:
    token = str(await audit_service.get_setting(db, "fonnte_token", "") or "").strip()
    enabled = bool(await audit_service.get_setting(db, "fonnte_enabled", False))
    return {"enabled": enabled, "configured": bool(token)}


# ---------- Branches ----------
class BranchCreateRequest(BaseModel):
    kode: str = Field(min_length=2, max_length=24)
    nama: str = Field(min_length=2, max_length=128)
    alamat: str | None = Field(default=None, max_length=255)
    whatsapp: str | None = Field(default=None, max_length=32)


class BranchUpdateRequest(BaseModel):
    nama: str | None = Field(default=None, min_length=2, max_length=128)
    alamat: str | None = Field(default=None, max_length=255)
    whatsapp: str | None = Field(default=None, max_length=32)
    is_active: bool | None = None


@router.get("/platform/branches")
async def list_branches(user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(Branch).order_by(Branch.id))).all()
    return {"branches": [_branch_dict(b) for b in rows]}


@router.post("/platform/branches", status_code=status.HTTP_201_CREATED)
async def create_branch(
    payload: BranchCreateRequest,
    owner: User = Depends(require_owner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    kode = payload.kode.strip().upper().replace(" ", "-")
    dup = (await db.scalars(select(Branch).where(func.upper(Branch.kode) == kode).limit(1))).first()
    if dup:
        raise AppError(409, "branch_exists", f"Kode cabang '{kode}' sudah ada.")
    wa = fonnte_service.normalize_whatsapp(payload.whatsapp) if payload.whatsapp else None
    b = Branch(
        owner_id=owner.id,
        kode=kode,
        nama=payload.nama.strip(),
        alamat=payload.alamat,
        whatsapp=wa,
        is_active=True,
    )
    db.add(b)
    await audit_service.record_audit(db, actor=owner.username, action="branch_created", target=f"{kode} - {b.nama}")
    await db.commit()
    return {"branch": _branch_dict(b)}


@router.patch("/platform/branches/{branch_id}")
async def update_branch(
    branch_id: int,
    payload: BranchUpdateRequest,
    owner: User = Depends(require_owner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    b = await db.get(Branch, branch_id)
    if b is None:
        raise AppError(404, "not_found", "Cabang tidak ditemukan.")
    for k, v in payload.model_dump(exclude_unset=True).items():
        if k == "whatsapp" and v:
            v = fonnte_service.normalize_whatsapp(v)
        setattr(b, k, v)
    await db.commit()
    return {"branch": _branch_dict(b)}


@router.delete("/platform/branches/{branch_id}", status_code=204)
async def delete_branch(
    branch_id: int,
    owner: User = Depends(require_owner),
    db: AsyncSession = Depends(get_db),
) -> None:
    b = await db.get(Branch, branch_id)
    if b:
        await db.delete(b)
        await db.commit()


# ---------- Owner Staff Management ----------
class StaffCreateRequest(BaseModel):
    username: str = Field(min_length=3, max_length=32, pattern=r"^[A-Za-z0-9_.-]+$")
    password: str = Field(min_length=6, max_length=128)
    full_name: str | None = Field(default=None, max_length=128)
    role: str = Field(default="cashier", pattern=r"^(cashier|supervisor|teknisi)$")
    whatsapp: str | None = Field(default=None, max_length=32)
    branch_id: int | None = None


class StaffUpdateRequest(BaseModel):
    full_name: str | None = Field(default=None, max_length=128)
    role: str | None = Field(default=None, pattern=r"^(cashier|supervisor|teknisi)$")
    whatsapp: str | None = Field(default=None, max_length=32)
    branch_id: int | None = None
    is_active: bool | None = None
    new_password: str | None = Field(default=None, min_length=6, max_length=128)


@router.get("/platform/staff")
async def list_staff(owner: User = Depends(require_owner), db: AsyncSession = Depends(get_db)) -> dict:
    stmt = select(User).where(User.role.notin_([ROLE_DEVELOPER, ROLE_MEMBER])).order_by(User.id)
    if owner.role != ROLE_DEVELOPER:
        stmt = stmt.where(User.role.notin_([ROLE_OWNER]))
    rows = (await db.scalars(stmt)).all()
    return {"staff": [user_to_dict(u) for u in rows]}


@router.post("/platform/staff", status_code=status.HTTP_201_CREATED)
async def create_staff(
    payload: StaffCreateRequest,
    owner: User = Depends(require_owner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    dup = (await db.scalars(select(User).where(func.lower(User.username) == payload.username.lower()).limit(1))).first()
    if dup:
        raise AppError(409, "username_taken", f"Username '{payload.username}' sudah dipakai.")
    wa = fonnte_service.normalize_whatsapp(payload.whatsapp) if payload.whatsapp else None
    u = User(
        username=payload.username.strip(),
        full_name=payload.full_name,
        role=payload.role,
        whatsapp=wa,
        branch_id=payload.branch_id,
        owner_id=owner.id,
        password_hash=hash_password(payload.password),
        is_active=True,
    )
    db.add(u)
    await audit_service.record_audit(db, actor=owner.username, action="staff_created", target=f"{u.username} ({u.role})")
    await db.commit()
    return {"staff": user_to_dict(u)}


@router.patch("/platform/staff/{user_id}")
async def update_staff(
    user_id: int,
    payload: StaffUpdateRequest,
    owner: User = Depends(require_owner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    u = await db.get(User, user_id)
    if u is None or u.role in (ROLE_DEVELOPER, ROLE_MEMBER):
        raise AppError(404, "not_found", "Akun staf tidak ditemukan.")
    if u.role in OWNER_ROLES and owner.role != ROLE_DEVELOPER and u.id != owner.id:
        raise AppError(403, "forbidden", "Tidak dapat mengubah akun owner lain.")
    changes = payload.model_dump(exclude_unset=True)
    if "new_password" in changes and changes["new_password"]:
        u.password_hash = hash_password(changes.pop("new_password"))
    if "whatsapp" in changes and changes["whatsapp"]:
        changes["whatsapp"] = fonnte_service.normalize_whatsapp(changes["whatsapp"])
    for k, v in changes.items():
        if k != "new_password":
            setattr(u, k, v)
    await audit_service.record_audit(db, actor=owner.username, action="staff_updated", target=u.username)
    await db.commit()
    return {"staff": user_to_dict(u)}


# ---------- Owner Per-Cashier Revenue Report ----------
@router.get("/platform/cashier-report")
async def cashier_report(
    from_date: str | None = None,
    to_date: str | None = None,
    owner: User = Depends(require_owner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Exact breakdown of how much revenue each cashier brought in (rentals, F&B, methods, voids, shifts, risk)."""
    tx_q = select(Transaction)
    pos_q = select(PosSale)
    exp_q = select(Expense)
    sh_q = select(Shift)
    au_q = select(AuditLog)
    if from_date:
        start = reports.day_bounds(reports.parse_day(from_date))[0]
        tx_q = tx_q.where(Transaction.sold_at >= start)
        pos_q = pos_q.where(PosSale.sold_at >= start)
        exp_q = exp_q.where(Expense.created_at >= start)
        sh_q = sh_q.where(Shift.opened_at >= start)
        au_q = au_q.where(AuditLog.created_at >= start)
    if to_date:
        end = reports.day_bounds(reports.parse_day(to_date))[1]
        tx_q = tx_q.where(Transaction.sold_at < end)
        pos_q = pos_q.where(PosSale.sold_at < end)
        exp_q = exp_q.where(Expense.created_at < end)
        sh_q = sh_q.where(Shift.opened_at < end)
        au_q = au_q.where(AuditLog.created_at < end)

    txs = (await db.scalars(tx_q)).all()
    sales = (await db.scalars(pos_q)).all()
    exps = (await db.scalars(exp_q)).all()
    shifts = (await db.scalars(sh_q)).all()
    audits = (await db.scalars(au_q)).all()

    by_user: dict[str, dict[str, Any]] = {}

    def _bucket(name: str | None) -> dict[str, Any]:
        key = (name or "system").strip() or "system"
        return by_user.setdefault(key, {
            "cashier": key,
            "sewa_count": 0,
            "sewa_total": 0,
            "fnb_count": 0,
            "fnb_total": 0,
            "tunai": 0,
            "qris": 0,
            "transfer": 0,
            "saldo": 0,
            "pengeluaran": 0,
            "discount_total": 0,
            "void_count": 0,
            "shift_count": 0,
            "selisih_total": 0,
            "risk_score": 0,
            "grand_total": 0,
        })

    for t in txs:
        b = _bucket(t.cashier)
        if t.is_void:
            b["void_count"] += 1
            continue
        b["sewa_count"] += 1
        b["sewa_total"] += t.amount_paid
        b["discount_total"] += t.discount_amount or 0
        if t.pay_method in ("tunai", "qris", "transfer", "saldo"):
            b[t.pay_method] += t.amount_paid
        b["grand_total"] = b["sewa_total"] + b["fnb_total"]

    for s in sales:
        b = _bucket(s.cashier)
        b["fnb_count"] += 1
        b["fnb_total"] += s.total
        if s.pay_method in ("tunai", "qris", "transfer", "saldo"):
            b[s.pay_method] += s.total
        b["grand_total"] = b["sewa_total"] + b["fnb_total"]

    for e in exps:
        if e.status == "aktif":
            _bucket(e.created_by)["pengeluaran"] += e.jumlah

    for sh in shifts:
        b = _bucket(sh.closed_by)
        if sh.closed_by:
            b["shift_count"] += 1
            b["selisih_total"] += sh.selisih or 0

    for a in audits:
        b = _bucket(a.actor)
        b["risk_score"] = min(100, b["risk_score"] + (a.risk_points or 0))

    rows = sorted(by_user.values(), key=lambda r: r["grand_total"], reverse=True)
    return {
        "cashiers": rows,
        "totals": {
            "sewa_total": sum(r["sewa_total"] for r in rows),
            "fnb_total": sum(r["fnb_total"] for r in rows),
            "grand_total": sum(r["grand_total"] for r in rows),
            "pengeluaran": sum(r["pengeluaran"] for r in rows),
        },
    }


# ---------- Master Developer Panel ----------
class OwnerCreateRequest(BaseModel):
    username: str = Field(min_length=3, max_length=32, pattern=r"^[A-Za-z0-9_.-]+$")
    password: str = Field(min_length=6, max_length=128)
    full_name: str | None = Field(default=None, max_length=128)
    brand_name: str | None = Field(default=None, max_length=128)
    brand_logo_url: str | None = Field(default=None, max_length=1000)
    whatsapp: str | None = Field(default=None, max_length=32)


class OwnerUpdateRequest(BaseModel):
    full_name: str | None = Field(default=None, max_length=128)
    brand_name: str | None = Field(default=None, max_length=128)
    brand_logo_url: str | None = Field(default=None, max_length=1000)
    whatsapp: str | None = Field(default=None, max_length=32)
    is_active: bool | None = None
    new_password: str | None = Field(default=None, min_length=6, max_length=128)


@router.get("/developer/owners")
async def dev_list_owners(dev: User = Depends(require_developer), db: AsyncSession = Depends(get_db)) -> dict:
    owners = (await db.scalars(select(User).where(User.role.in_(["owner", "admin"])).order_by(User.id))).all()
    all_users = (await db.scalars(select(User))).all()
    all_branches = (await db.scalars(select(Branch))).all()
    out = []
    for o in owners:
        d = user_to_dict(o)
        d["cashier_count"] = sum(1 for u in all_users if u.owner_id == o.id)
        d["branch_count"] = sum(1 for b in all_branches if b.owner_id == o.id)
        out.append(d)
    return {"owners": out}


@router.post("/developer/owners", status_code=status.HTTP_201_CREATED)
async def dev_create_owner(
    payload: OwnerCreateRequest,
    dev: User = Depends(require_developer),
    db: AsyncSession = Depends(get_db),
) -> dict:
    dup = (await db.scalars(select(User).where(func.lower(User.username) == payload.username.lower()).limit(1))).first()
    if dup:
        raise AppError(409, "username_taken", f"Username '{payload.username}' sudah dipakai.")
    wa = fonnte_service.normalize_whatsapp(payload.whatsapp) if payload.whatsapp else None
    o = User(
        username=payload.username.strip(),
        full_name=payload.full_name,
        role=ROLE_OWNER,
        brand_name=payload.brand_name,
        brand_logo_url=payload.brand_logo_url,
        whatsapp=wa,
        password_hash=hash_password(payload.password),
        is_active=True,
    )
    db.add(o)
    await db.flush()
    if payload.brand_name:
        await audit_service.set_settings(db, {"cafe_name": payload.brand_name})
    if payload.brand_logo_url:
        await audit_service.set_settings(db, {"logo_url": payload.brand_logo_url})
    await audit_service.record_audit(db, actor=dev.username, action="dev_owner_created", target=o.username)
    await db.commit()
    return {"owner": user_to_dict(o)}


@router.patch("/developer/owners/{owner_id}")
async def dev_update_owner(
    owner_id: int,
    payload: OwnerUpdateRequest,
    dev: User = Depends(require_developer),
    db: AsyncSession = Depends(get_db),
) -> dict:
    o = await db.get(User, owner_id)
    if o is None or o.role not in ("owner", "admin"):
        raise AppError(404, "not_found", "Akun owner tidak ditemukan.")
    changes = payload.model_dump(exclude_unset=True)
    if "new_password" in changes and changes["new_password"]:
        o.password_hash = hash_password(changes.pop("new_password"))
    if "whatsapp" in changes and changes["whatsapp"]:
        changes["whatsapp"] = fonnte_service.normalize_whatsapp(changes["whatsapp"])
    for k, v in changes.items():
        if k != "new_password":
            setattr(o, k, v)
    await audit_service.record_audit(
        db, actor=dev.username, action="dev_owner_updated", target=o.username,
        detail=f"active={o.is_active}",
    )
    await db.commit()
    return {"owner": user_to_dict(o)}


@router.get("/developer/system")
async def dev_system_info(dev: User = Depends(require_developer), db: AsyncSession = Depends(get_db)) -> dict:
    fonnte_tok = str(await audit_service.get_setting(db, "fonnte_token", "") or "").strip()
    return {
        "owners": int((await db.scalar(select(func.count()).select_from(User).where(User.role.in_(["owner", "admin"])))) or 0),
        "staff": int((await db.scalar(select(func.count()).select_from(User).where(User.role.in_(["cashier", "supervisor", "teknisi"])))) or 0),
        "members": int((await db.scalar(select(func.count()).select_from(Member))) or 0),
        "branches": int((await db.scalar(select(func.count()).select_from(Branch))) or 0),
        "units": int((await db.scalar(select(func.count()).select_from(PC))) or 0),
        "pending_orders": int((await db.scalar(select(func.count()).select_from(SelfOrder).where(SelfOrder.status == "pending"))) or 0),
        "fonnte_configured": bool(fonnte_tok),
        "gdrive": gdrive_service.status_summary(),
    }
