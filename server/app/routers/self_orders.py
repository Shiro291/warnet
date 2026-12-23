"""Customer self-order (session, extend, F&B) + strict QRIS notification webhook + manual ACC/Reject."""
from __future__ import annotations

import hmac
import json
import secrets
from datetime import datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, Header, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_db
from ..deps import require_staff
from ..errors import AppError
from ..models import (
    Member,
    MemberMutasi,
    PC,
    Pricing,
    Product,
    SelfOrder,
    User,
    utcnow,
)
from ..serializers import iso
from ..services import audit as audit_service
from ..services import fonnte as fonnte_service
from ..services import pcs as pc_service
from ..services import pos as pos_service
from ..services import pricing as pricing_service
from ..services import qris_parser
from ..services import sessions as session_service

router = APIRouter(tags=["self-orders"])


def _order_dict(o: SelfOrder) -> dict[str, Any]:
    return {
        "id": o.id,
        "order_code": o.order_code,
        "pc_id": o.pc_id,
        "pc_name": o.pc_name,
        "order_type": o.order_type,
        "tier_id": o.tier_id,
        "minutes": o.minutes,
        "items": json.loads(o.items_json) if o.items_json else [],
        "base_amount": o.base_amount,
        "unique_code": o.unique_code,
        "total_amount": o.total_amount,
        "pay_method": o.pay_method,
        "member_id": o.member_id,
        "status": o.status,
        "approved_by": o.approved_by,
        "notif_package": o.notif_package,
        "notif_raw": o.notif_raw,
        "created_at": iso(o.created_at),
        "expires_at": iso(o.expires_at),
        "resolved_at": iso(o.resolved_at),
    }


async def _fulfill_order(db: AsyncSession, o: SelfOrder, actor_user: User | None, approved_by: str) -> dict[str, Any]:
    now = utcnow()
    pc = await pc_service.load_pc(db, o.pc_id)
    if actor_user is None:
        actor_user = (
            await db.scalars(
                select(User).where(User.is_active.is_(True), User.role.in_(("owner", "admin", "developer"))).limit(1)
            )
        ).first()
    if actor_user is None:
        raise AppError(500, "no_admin", "Tidak ada akun owner/admin aktif untuk memproses pesanan.")

    pay = "qris" if o.pay_method == "qris_unik" else o.pay_method
    if o.order_type in ("session", "extend"):
        active = pc_service.effective_session(pc, now)
        use_saved = o.minutes if o.pay_method == "saved_minutes" else 0
        if active is not None:
            if o.pay_method == "saved_minutes" and o.member_id:
                m = await db.get(Member, o.member_id)
                if m is None or m.saved_minutes < o.minutes:
                    raise AppError(409, "saved_minutes_insufficient", "Sisa waktu tersimpan member tidak cukup.")
                m.saved_minutes -= o.minutes
                db.add(MemberMutasi(
                    member_id=m.id, jenis="pakai_waktu", jumlah=-o.minutes,
                    saldo_akhir=m.saldo, keterangan=f"Pakai {o.minutes}m di {pc.name} ({o.order_code})",
                    created_by=approved_by,
                ))
                await session_service.extend_session(
                    db, active.id, o.minutes, o.tier_id, f"Sisa waktu member {o.order_code}", actor_user, pay_method="saved_minutes"
                )
            elif o.pay_method == "saldo" and o.member_id:
                m = await db.get(Member, o.member_id)
                if m is None or m.saldo < o.base_amount:
                    raise AppError(409, "saldo_insufficient", "Saldo member tidak cukup untuk tambah waktu.")
                m.saldo -= o.base_amount
                db.add(MemberMutasi(
                    member_id=m.id, jenis="pakai_saldo", jumlah=-o.base_amount,
                    saldo_akhir=m.saldo, keterangan=f"Tambah {o.minutes}m di {pc.name} ({o.order_code})",
                    created_by=approved_by,
                ))
                await session_service.extend_session(
                    db, active.id, o.minutes, o.tier_id, f"Self-order {o.order_code}", actor_user, pay_method="saldo"
                )
            else:
                await session_service.extend_session(
                    db, active.id, o.minutes, o.tier_id, f"Self-order {o.order_code}", actor_user, pay_method=pay
                )
        else:
            await session_service.start_session(
                db, pc.id, o.tier_id, 0 if use_saved > 0 else o.minutes,
                f"Self-order {o.order_code}", actor_user,
                pay_method="saved_minutes" if use_saved > 0 else pay,
                member_id=o.member_id,
                use_saved_minutes=use_saved,
            )
    elif o.order_type == "fnb":
        items = json.loads(o.items_json or "[]")
        pairs = [(int(i["product_id"]), int(i["qty"])) for i in items]
        if o.pay_method == "saldo" and o.member_id:
            m = await db.get(Member, o.member_id)
            if m is None or m.saldo < o.base_amount:
                raise AppError(409, "saldo_insufficient", "Saldo member tidak cukup untuk pesanan F&B.")
            m.saldo -= o.base_amount
            db.add(MemberMutasi(
                member_id=m.id, jenis="pakai_saldo", jumlah=-o.base_amount,
                saldo_akhir=m.saldo, keterangan=f"Pesan F&B {o.order_code} ({pc.name})",
                created_by=approved_by,
            ))
            await pos_service.sell(db, actor_user, pairs, "saldo", pc.name, f"Self-order {o.order_code}")
        else:
            await pos_service.sell(db, actor_user, pairs, pay, pc.name, f"Self-order {o.order_code}")

    o.status = "approved"
    o.approved_by = approved_by
    o.resolved_at = now
    await audit_service.record_audit(
        db, actor=approved_by, action="self_order_approved", target=f"{o.order_code} ({o.pc_name})",
        detail=f"Rp{o.total_amount:,} ({o.order_type})",
    )
    await db.commit()

    # Send WhatsApp receipt via Fonnte when member has a valid WA number
    if o.member_id:
        m = await db.get(Member, o.member_id)
        if m and m.hp:
            await fonnte_service.send_whatsapp(
                db,
                m.hp,
                f"*Struk Order {o.order_code}* ✅\n"
                f"Unit: {o.pc_name}\n"
                f"Jenis: {o.order_type.upper()} {f'({o.minutes} mnt)' if o.minutes else ''}\n"
                f"Total: Rp{o.total_amount:,} ({o.pay_method})\n"
                f"Sisa Waktu Tersimpan: {m.saved_minutes} mnt\n"
                f"Sisa Saldo: Rp{m.saldo:,}",
            )
    return _order_dict(o)


class SelfOrderItemIn(BaseModel):
    product_id: int
    qty: int = Field(ge=1, le=50)


class SelfOrderCreate(BaseModel):
    tv_token: str = Field(min_length=4, max_length=128)
    order_type: str = Field(pattern=r"^(session|extend|fnb)$")
    tier_id: int | None = None
    minutes: int = Field(default=60, ge=0, le=1440)
    items: list[SelfOrderItemIn] = Field(default_factory=list)
    pay_method: str = Field(default="qris_unik", pattern=r"^(qris_unik|tunai|saldo)$")
    member_kode: str | None = Field(default=None, max_length=32)


@router.post("/public/self-order", status_code=status.HTTP_201_CREATED)
async def create_self_order(payload: SelfOrderCreate, db: AsyncSession = Depends(get_db)) -> dict:
    if not await audit_service.get_setting(db, "self_order_enabled", True):
        raise AppError(403, "self_order_disabled", "Order mandiri sedang dinonaktifkan.")
    now = utcnow()
    pc = (await db.scalars(select(PC).where(PC.tv_token == payload.tv_token))).first()
    if pc is None or pc.is_hidden:
        raise AppError(404, "tv_unknown", "Unit TV tidak ditemukan.")

    base_amount = 0
    items_snap: list[dict[str, Any]] = []
    if payload.order_type in ("session", "extend"):
        if payload.minutes < 1:
            raise AppError(422, "invalid_minutes", "Durasi minimal 1 menit.")
        tier = await pricing_service.get_tier(db, payload.tier_id) if payload.tier_id else (
            await pricing_service.get_tier(db, pc.default_tier_id) if pc.default_tier_id else None
        )
        if tier is None:
            raise AppError(422, "tier_required", "Pilih tarif bermain terlebih dahulu.")
        payload.tier_id = tier.id
        base_amount = pricing_service.compute_price(tier.price_per_hour, payload.minutes)
    else:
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

    member: Member | None = None
    if payload.pay_method == "saldo":
        if not payload.member_kode:
            raise AppError(422, "member_required", "Masukkan kode member untuk bayar pakai saldo.")
        member = (await db.scalars(select(Member).where(Member.kode == payload.member_kode.strip().upper()))).first()
        if member is None or not member.is_active:
            raise AppError(404, "member_not_found", "Kode member tidak ditemukan.")
        if member.saldo < base_amount:
            raise AppError(409, "saldo_insufficient", f"Saldo member kurang (tersisa Rp{member.saldo:,}).")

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
        minutes=payload.minutes,
        items_json=json.dumps(items_snap) if items_snap else None,
        base_amount=base_amount,
        unique_code=unique_code,
        total_amount=total_amount,
        pay_method=payload.pay_method,
        member_id=member.id if member else None,
        status="pending",
        expires_at=now + timedelta(minutes=15),
    )
    db.add(order)
    await db.flush()

    if payload.pay_method == "saldo" and member is not None:
        res = await _fulfill_order(db, order, None, f"saldo:{member.kode}")
        return {"order": res, "auto_approved": True}

    await audit_service.notify(
        db, category="order", severity="info",
        title=f"Order Mandiri {order.order_code} ({pc.name})",
        body=f"{order.order_type.upper()} · Total Rp{order.total_amount:,} ({order.pay_method})",
        link_tab="ops", push_telegram=True,
    )
    await db.commit()
    return {"order": _order_dict(order), "auto_approved": False}


@router.get("/self-orders")
async def list_self_orders(user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(SelfOrder).order_by(SelfOrder.created_at.desc()).limit(100))).all()
    return {"orders": [_order_dict(r) for r in rows]}


@router.post("/self-orders/{order_id}/approve")
async def approve_self_order(
    order_id: int, user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)
) -> dict:
    o = await db.get(SelfOrder, order_id)
    if o is None or o.status != "pending":
        raise AppError(404, "not_found", "Order pending tidak ditemukan.")
    res = await _fulfill_order(db, o, user, f"manual:{user.username}")
    return {"order": res}


@router.post("/self-orders/{order_id}/reject")
async def reject_self_order(
    order_id: int, user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)
) -> dict:
    o = await db.get(SelfOrder, order_id)
    if o is None or o.status != "pending":
        raise AppError(404, "not_found", "Order pending tidak ditemukan.")
    o.status = "rejected"
    o.approved_by = f"manual:{user.username}"
    o.resolved_at = utcnow()
    await db.commit()
    return {"order": _order_dict(o)}


class QrisWebhookRequest(BaseModel):
    package_name: str = Field(min_length=1, max_length=128)
    title: str = Field(default="", max_length=256)
    text: str = Field(default="", max_length=1000)


@router.post("/public/qris-webhook")
async def qris_notification_webhook(
    payload: QrisWebhookRequest,
    x_webhook_secret: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Receive Android NotificationListenerService payload -> strict parse -> auto-approve if toggle ON."""
    expected = str(await audit_service.get_setting(db, "qris_webhook_secret", "") or "")
    if not expected or not x_webhook_secret or not hmac.compare_digest(x_webhook_secret, expected):
        raise AppError(403, "invalid_webhook_secret", "Webhook secret tidak valid.")

    amount, reason = qris_parser.parse_payment_notification(payload.package_name, payload.title, payload.text)
    if amount is None:
        await audit_service.record_audit(
            db, actor="qris_webhook", action="notif_ignored", target=payload.package_name, detail=reason
        )
        await db.commit()
        return {"matched": False, "reason": reason}

    auto_enabled = bool(await audit_service.get_setting(db, "qris_auto_verify_enabled", False))
    now = utcnow()
    matches = (
        await db.scalars(
            select(SelfOrder).where(
                SelfOrder.status == "pending",
                SelfOrder.pay_method == "qris_unik",
                SelfOrder.total_amount == amount,
                SelfOrder.expires_at > now,
            )
        )
    ).all()

    if len(matches) != 1:
        await audit_service.record_audit(
            db, actor="qris_webhook", action="notif_unmatched", target=f"Rp{amount:,}",
            detail=f"candidates={len(matches)}",
        )
        await db.commit()
        return {"matched": False, "reason": f"candidates:{len(matches)}", "amount": amount}

    order = matches[0]
    order.notif_package = payload.package_name
    order.notif_raw = f"{payload.title} | {payload.text}"[:500]

    if not auto_enabled:
        await audit_service.notify(
            db, category="order", severity="info",
            title=f"Notif QRIS Rp{amount:,} cocok dengan {order.order_code}",
            body="Mode otomatis NONAKTIF — silakan klik ACC manual di dashboard.",
            link_tab="ops",
        )
        await db.commit()
        return {"matched": True, "auto_approved": False, "order_code": order.order_code, "amount": amount}

    res = await _fulfill_order(db, order, None, f"auto:{payload.package_name}")
    return {"matched": True, "auto_approved": True, "order": res}
