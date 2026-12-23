"""Customer Member Portal API (accessible from Vercel outside Wi-Fi) + Cashier QR Member Lookup."""
from __future__ import annotations

import json
import secrets
from datetime import timedelta
from typing import Any

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..database import get_db
from ..deps import require_member, require_staff
from ..errors import AppError
from ..models import (
    Branch,
    Member,
    MemberMutasi,
    PC,
    Pricing,
    Product,
    SelfOrder,
    User,
    utcnow,
)
from ..serializers import iso, pc_to_dict, pricing_to_dict
from ..services import audit as audit_service
from ..services import fonnte as fonnte_service
from ..services import pcs as pc_service
from ..services import pricing as pricing_service
from ..services.qris_dynamic import DEFAULT_QRIS_MERCHANT, DEFAULT_QRIS_NMID, DEFAULT_QRIS_STATIC, build_dynamic_qris
from .self_orders import _fulfill_order, _order_dict

router = APIRouter(tags=["member-portal"])


async def _load_user_member(db: AsyncSession, user: User) -> Member:
    if not user.member_id:
        raise AppError(404, "no_member_profile", "Akun ini belum terhubung ke profil member.")
    m = await db.get(Member, user.member_id)
    if m is None or not m.is_active:
        raise AppError(404, "member_not_found", "Profil member tidak ditemukan atau nonaktif.")
    return m


def _member_dict(m: Member) -> dict[str, Any]:
    return {
        "id": m.id,
        "kode": m.kode,
        "nama": m.nama,
        "hp": m.hp,
        "email": m.email,
        "saldo": m.saldo,
        "poin": m.poin,
        "stamp": m.stamp,
        "tier": m.tier,
        "discount_pct": m.discount_pct,
        "saved_minutes": m.saved_minutes,
        "saved_minutes_expires_at": iso(m.saved_minutes_expires_at),
        "is_active": m.is_active,
        "qr_svg_url": f"/api/public/qr?text={m.kode}",
    }


@router.get("/member/me")
async def member_me(user: User = Depends(require_member), db: AsyncSession = Depends(get_db)) -> dict:
    """Member's own dashboard: profile, QR code, saved minutes, saldo, mutasi & orders."""
    m = await _load_user_member(db, user)
    mutasi = (
        await db.scalars(
            select(MemberMutasi)
            .where(MemberMutasi.member_id == m.id)
            .order_by(MemberMutasi.created_at.desc())
            .limit(40)
        )
    ).all()
    orders = (
        await db.scalars(
            select(SelfOrder)
            .where(SelfOrder.member_id == m.id)
            .order_by(SelfOrder.created_at.desc())
            .limit(30)
        )
    ).all()
    return {
        "member": _member_dict(m),
        "mutasi": [
            {
                "id": x.id,
                "jenis": x.jenis,
                "jumlah": x.jumlah,
                "saldo_akhir": x.saldo_akhir,
                "keterangan": x.keterangan,
                "created_at": iso(x.created_at),
            }
            for x in mutasi
        ],
        "orders": [_order_dict(o) for o in orders],
    }


@router.get("/member/live")
async def member_live(user: User = Depends(require_member), db: AsyncSession = Depends(get_db)) -> dict:
    """Live TV/PC availability, remaining time of ALL playing TVs, F&B menu, and branches (no sensitive staff data)."""
    now = utcnow()
    pcs = await pc_service.list_pcs(db, include_hidden=False)
    branches = (await db.scalars(select(Branch).where(Branch.is_active.is_(True)).order_by(Branch.id))).all()
    tiers = (await db.scalars(select(Pricing).where(Pricing.is_active.is_(True)).order_by(Pricing.sort_order))).all()
    products = (
        await db.scalars(select(Product).where(Product.is_active.is_(True)).order_by(Product.sort_order, Product.nama))
    ).all()

    units = []
    for p in pcs:
        d = pc_to_dict(p, now)
        sess = d.get("session")
        units.append({
            "id": p.id,
            "name": p.name,
            "device_type": p.device_type,
            "kategori": p.kategori,
            "branch_id": p.branch_id,
            "status": d["status"],
            "is_cleaning": d["is_cleaning"],
            "remaining_seconds": d["remaining_seconds"],
            "is_open_billing": bool(sess and sess.get("is_open_billing")),
            "is_paused": bool(sess and sess.get("is_paused")),
            "tier": sess.get("tier") if sess else None,
            "default_tier_id": p.default_tier_id,
        })

    return {
        "cafe_name": await audit_service.get_setting(db, "cafe_name", settings.cafe_name),
        "running_text": await audit_service.get_setting(db, "running_text", ""),
        "qris_merchant_name": await audit_service.get_setting(db, "qris_merchant_name", DEFAULT_QRIS_MERCHANT),
        "qris_nmid": await audit_service.get_setting(db, "qris_nmid", DEFAULT_QRIS_NMID),
        "branches": [{"id": b.id, "kode": b.kode, "nama": b.nama, "alamat": b.alamat} for b in branches],
        "units": units,
        "tiers": [pricing_to_dict(t) for t in tiers],
        "products": [
            {
                "id": pr.id,
                "nama": pr.nama,
                "kategori": pr.kategori,
                "harga": pr.harga,
                "stok": pr.stok,
                "available": pr.stok is None or pr.stok > 0,
            }
            for pr in products
        ],
        "server_time": iso(now),
    }


class MemberOrderItem(BaseModel):
    product_id: int
    qty: int = Field(ge=1, le=50)


class MemberOrderCreate(BaseModel):
    pc_id: int
    order_type: str = Field(pattern=r"^(session|extend|fnb)$")
    tier_id: int | None = None
    minutes: int = Field(default=60, ge=0, le=1440)
    items: list[MemberOrderItem] = Field(default_factory=list)
    pay_method: str = Field(default="qris_unik", pattern=r"^(qris_unik|tunai|saldo|saved_minutes)$")


@router.post("/member/order", status_code=status.HTTP_201_CREATED)
async def member_create_order(
    payload: MemberOrderCreate,
    user: User = Depends(require_member),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Place a play-time or F&B order directly from the Member Portal (no Wi-Fi required)."""
    m = await _load_user_member(db, user)
    now = utcnow()
    pc = await pc_service.load_pc(db, payload.pc_id)
    if pc.is_hidden:
        raise AppError(404, "pc_hidden", "Unit tidak tersedia.")

    base_amount = 0
    items_snap: list[dict[str, Any]] = []
    if payload.order_type in ("session", "extend"):
        if payload.minutes < 1:
            raise AppError(422, "invalid_minutes", "Durasi minimal 1 menit.")
        if payload.pay_method == "saved_minutes":
            if m.saved_minutes < payload.minutes:
                raise AppError(409, "saved_minutes_insufficient", f"Sisa waktu tersimpan Anda hanya {m.saved_minutes} menit.")
            if m.saved_minutes_expires_at and m.saved_minutes_expires_at < now:
                raise AppError(409, "saved_minutes_expired", "Simpanan sisa waktu sudah kedaluwarsa.")
            tier_id = payload.tier_id or pc.default_tier_id
            payload.tier_id = tier_id
            base_amount = 0
        else:
            tier = await pricing_service.get_tier(db, payload.tier_id) if payload.tier_id else (
                await pricing_service.get_tier(db, pc.default_tier_id) if pc.default_tier_id else None
            )
            if tier is None:
                raise AppError(422, "tier_required", "Pilih paket tarif terlebih dahulu.")
            payload.tier_id = tier.id
            raw = pricing_service.compute_price(tier.price_per_hour, payload.minutes)
            if m.discount_pct > 0:
                raw = max(0, raw - round(raw * m.discount_pct / 100))
            base_amount = raw
    else:
        if payload.pay_method == "saved_minutes":
            raise AppError(422, "invalid_method", "Sisa waktu tidak bisa dipakai untuk pesan makanan.")
        if not payload.items:
            raise AppError(422, "empty_items", "Pilih minimal 1 menu F&B.")
        for it in payload.items:
            p = await db.get(Product, it.product_id)
            if p is None or not p.is_active:
                raise AppError(404, "product_not_found", f"Produk #{it.product_id} tidak ditemukan.")
            if p.stok is not None and p.stok < it.qty:
                raise AppError(409, "stock_insufficient", f"Stok {p.nama} tidak cukup.")
            sub = p.harga * it.qty
            base_amount += sub
            items_snap.append({"product_id": p.id, "nama": p.nama, "qty": it.qty, "harga": p.harga, "subtotal": sub})

    if payload.pay_method == "saldo" and m.saldo < base_amount:
        raise AppError(409, "saldo_insufficient", f"Saldo member kurang (tersisa Rp{m.saldo:,}).")

    unique_code = 0
    total_amount = base_amount
    if payload.pay_method == "qris_unik" and base_amount > 0:
        active_totals = set(
            (await db.scalars(select(SelfOrder.total_amount).where(SelfOrder.status == "pending", SelfOrder.expires_at > now))).all()
        )
        for _ in range(50):
            cand = 100 + secrets.randbelow(899)
            if (base_amount + cand) not in active_totals:
                unique_code = cand
                total_amount = base_amount + cand
                break

    order = SelfOrder(
        order_code=f"ORD-{secrets.token_hex(3).upper()}",
        pc_id=pc.id,
        pc_name=pc.name,
        order_type=payload.order_type,
        tier_id=payload.tier_id,
        minutes=payload.minutes if payload.order_type != "fnb" else 0,
        items_json=json.dumps(items_snap) if items_snap else None,
        base_amount=base_amount,
        unique_code=unique_code,
        total_amount=total_amount,
        pay_method=payload.pay_method,
        member_id=m.id,
        status="pending",
        expires_at=now + timedelta(minutes=15),
    )
    db.add(order)
    await db.flush()

    if payload.pay_method in ("saldo", "saved_minutes"):
        res = await _fulfill_order(db, order, None, f"{payload.pay_method}:{m.kode}")
        return {"order": res, "auto_approved": True, "member": _member_dict(m)}

    await audit_service.notify(
        db,
        category="order",
        severity="info",
        title=f"Order Member {m.nama} ({order.order_code})",
        body=f"{pc.name} · {order.order_type.upper()} · Rp{order.total_amount:,} ({order.pay_method})",
        link_tab="ops",
        push_telegram=True,
    )
    await db.commit()

    static_raw = str(await audit_service.get_setting(db, "qris_static_payload", DEFAULT_QRIS_STATIC) or DEFAULT_QRIS_STATIC)
    qris_payload = build_dynamic_qris(static_raw, order.total_amount) if order.pay_method == "qris_unik" and order.total_amount > 0 else None
    return {
        "order": _order_dict(order),
        "auto_approved": False,
        "qris_payload": qris_payload,
        "qris_svg_url": f"/api/public/qris-svg?amount={order.total_amount}" if qris_payload else None,
    }


@router.post("/member/orders/{order_id}/cancel")
async def member_cancel_order(
    order_id: int,
    user: User = Depends(require_member),
    db: AsyncSession = Depends(get_db),
) -> dict:
    m = await _load_user_member(db, user)
    o = await db.get(SelfOrder, order_id)
    if o is None or o.member_id != m.id or o.status != "pending":
        raise AppError(404, "not_found", "Pesanan pending tidak ditemukan.")
    o.status = "rejected"
    o.approved_by = f"member:{m.kode}"
    o.resolved_at = utcnow()
    await db.commit()
    return {"order": _order_dict(o)}


@router.get("/members/lookup")
async def staff_lookup_member(
    code: str = Query(min_length=2, max_length=64),
    user: User = Depends(require_staff),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Cashier scans Member QR (MBR-XXXXXX) or enters WA number to see saved time, saldo & tier."""
    q = code.strip()
    m = (await db.scalars(select(Member).where(func.upper(Member.kode) == q.upper()).limit(1))).first()
    if m is None:
        wa = fonnte_service.normalize_whatsapp(q)
        if wa:
            m = (await db.scalars(select(Member).where(Member.hp == wa).limit(1))).first()
    if m is None:
        m = (await db.scalars(select(Member).where(func.lower(Member.nama).contains(q.lower())).limit(1))).first()
    if m is None:
        raise AppError(404, "member_not_found", f"Member '{q}' tidak ditemukan.")
    mutasi = (
        await db.scalars(
            select(MemberMutasi)
            .where(MemberMutasi.member_id == m.id)
            .order_by(MemberMutasi.created_at.desc())
            .limit(10)
        )
    ).all()
    return {
        "member": _member_dict(m),
        "mutasi": [
            {
                "id": x.id,
                "jenis": x.jenis,
                "jumlah": x.jumlah,
                "saldo_akhir": x.saldo_akhir,
                "keterangan": x.keterangan,
                "created_at": iso(x.created_at),
            }
            for x in mutasi
        ],
    }
