"""Functions that turn model rows into the JSON dicts sent over REST and WebSocket."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from .models import (
    EXPENSE_LABELS,
    PC,
    Expense,
    PosSale,
    PosSaleItem,
    Pricing,
    Product,
    Session,
    Shift,
    Transaction,
    User,
    utcnow,
)


def iso(value: datetime | None) -> str | None:
    """Naive UTC datetime -> ISO-8601 string with a trailing Z."""
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")


def session_to_dict(session: Session, now: datetime | None = None) -> dict[str, Any]:
    remaining = 0
    if session.status == "active":
        if session.paused_at is not None:
            remaining = max(0, int((session.expires_at - session.paused_at).total_seconds()))
        else:
            remaining = max(0, int((session.expires_at - (now or utcnow())).total_seconds()))
    elapsed = max(0, int(((session.paused_at or session.ended_at or now or utcnow()) - session.started_at).total_seconds()) - (session.paused_total_seconds or 0))
    return {
        "id": session.id,
        "pc_id": session.pc_id,
        "status": session.status,
        "tier_id": session.tier_id,
        "tier": session.tier_name,
        "started_at": iso(session.started_at),
        "expires_at": iso(session.expires_at),
        "ended_at": iso(session.ended_at),
        "end_reason": session.end_reason,
        "remaining_seconds": remaining,
        "elapsed_seconds": elapsed,
        "is_open_billing": bool(session.is_open_billing),
        "is_paused": session.paused_at is not None,
        "paused_at": iso(session.paused_at),
        "bonus_seconds": session.bonus_seconds or 0,
        "member_id": session.member_id,
        "discount_amount": session.discount_amount or 0,
        "discount_reason": session.discount_reason,
        "voucher_code": session.voucher_code,
        "hdmi_label": session.hdmi_label,
        "minutes_purchased": session.minutes_purchased,
        "minutes_added": session.minutes_added,
        "total_minutes": session.minutes_purchased + session.minutes_added,
        "total_paid": session.total_paid,
        "cashier": session.cashier,
    }


def pc_to_dict(pc: PC, now: datetime | None = None) -> dict[str, Any]:
    from .services import pcs as pc_service  # local import: services depend on serializers

    now = now or utcnow()
    session = pc_service.effective_session(pc, now)
    locked = pc.agent_locked
    return {
        "id": pc.id,
        "identity": pc.identity,
        "name": pc.name,
        "device_type": pc.device_type,
        "tv_token": pc.tv_token,
        "plug_url": pc.plug_url,
        "status": pc.status,
        "online": pc_service.is_online(pc, now),
        "agent_locked": locked,
        # the agent is unlocked without a session (or locked with one): show a warning
        "desynced": locked is not None and locked == (session is not None),
        "active_window": pc.active_window,
        "active_app": pc.active_app,
        "ip_address": pc.ip_address,
        "hostname": pc.hostname,
        "agent_version": pc.agent_version,
        "last_seen_at": iso(pc.last_seen_at),
        "first_seen_at": iso(pc.first_seen_at),
        "default_tier_id": pc.default_tier_id,
        "is_hidden": pc.is_hidden,
        "sort_order": pc.sort_order,
        "cleaning_until": iso(pc.cleaning_until),
        "is_cleaning": bool(pc.cleaning_until and pc.cleaning_until > now),
        "catatan": pc.catatan,
        "hdmi_ports": pc.hdmi_ports,
        "active_hdmi": pc.active_hdmi,
        "mac_address": pc.mac_address,
        "kategori": pc.kategori,
        "session": session_to_dict(session, now) if session is not None else None,
        "remaining_seconds": (
            max(0, int((session.expires_at - (session.paused_at or now)).total_seconds()))
            if session else 0
        ),
    }


def transaction_to_dict(tx: Transaction) -> dict[str, Any]:
    return {
        "id": tx.id,
        "pc_id": tx.pc_id,
        "pc_name": tx.pc_name,
        "session_id": tx.session_id,
        "kind": tx.kind,
        "tier": tx.tier,
        "price_per_hour": tx.price_per_hour,
        "start_time": iso(tx.start_time),
        "end_time": iso(tx.end_time),
        "duration_minutes": tx.duration_minutes,
        "amount_paid": tx.amount_paid,
        "pay_method": tx.pay_method,
        "shift_id": tx.shift_id,
        "sold_at": iso(tx.sold_at),
        "cashier": tx.cashier,
        "note": tx.note,
        "discount_amount": tx.discount_amount or 0,
        "voucher_code": tx.voucher_code,
        "member_id": tx.member_id,
        "split_tunai": tx.split_tunai or 0,
        "split_qris": tx.split_qris or 0,
        "split_transfer": tx.split_transfer or 0,
        "split_saldo": tx.split_saldo or 0,
        "is_void": bool(tx.is_void),
        "void_reason": tx.void_reason,
        "category": tx.category or "rental",
    }


def pricing_to_dict(tier: Pricing) -> dict[str, Any]:
    return {
        "id": tier.id,
        "tier_name": tier.tier_name,
        "price_per_hour": tier.price_per_hour,
        "is_active": tier.is_active,
        "note": tier.note,
        "sort_order": tier.sort_order,
    }


def user_to_dict(user: User) -> dict[str, Any]:
    return {
        "id": user.id,
        "username": user.username,
        "full_name": user.full_name,
        "role": user.role,
        "whatsapp": user.whatsapp,
        "owner_id": user.owner_id,
        "branch_id": user.branch_id,
        "member_id": user.member_id,
        "brand_name": user.brand_name,
        "brand_logo_url": user.brand_logo_url,
        "is_active": user.is_active,
        "last_login_at": iso(user.last_login_at),
    }


def shift_to_dict(shift: Shift, opened_by: str | None = None) -> dict[str, Any]:
    return {
        "id": shift.id,
        "status": shift.status,
        "kas_awal": shift.kas_awal,
        "opened_at": iso(shift.opened_at),
        "closed_at": iso(shift.closed_at),
        "kas_fisik": shift.kas_fisik,
        "kas_seharusnya": shift.kas_seharusnya,
        "selisih": shift.selisih,
        "kas_ditinggal": shift.kas_ditinggal,
        "setoran": shift.setoran,
        "catatan": shift.catatan,
        "closed_by": shift.closed_by,
        "opened_by": opened_by,
        "handover_to": shift.handover_to,
        "handover_at": iso(shift.handover_at),
        "handover_note": shift.handover_note,
    }


def expense_to_dict(expense: Expense) -> dict[str, Any]:
    return {
        "id": expense.id,
        "shift_id": expense.shift_id,
        "kategori": expense.kategori,
        "kategori_label": EXPENSE_LABELS.get(expense.kategori, expense.kategori),
        "jumlah": expense.jumlah,
        "keterangan": expense.keterangan,
        "sumber": expense.sumber,
        "status": expense.status,
        "alasan_batal": expense.alasan_batal,
        "created_by": expense.created_by,
        "created_at": iso(expense.created_at),
    }


def product_to_dict(product: Product) -> dict[str, Any]:
    return {
        "id": product.id,
        "nama": product.nama,
        "kategori": product.kategori,
        "harga": product.harga,
        "stok": product.stok,
        "hpp": product.hpp or 0,
        "barcode": product.barcode,
        "bundling_qty": product.bundling_qty,
        "bundling_price": product.bundling_price,
        "is_active": product.is_active,
        "sort_order": product.sort_order,
    }


def pos_item_to_dict(item: PosSaleItem) -> dict[str, Any]:
    return {
        "id": item.id,
        "product_id": item.product_id,
        "nama": item.nama,
        "harga": item.harga,
        "qty": item.qty,
        "subtotal": item.subtotal,
    }


def pos_sale_to_dict(sale: PosSale, items: list[PosSaleItem] | None = None) -> dict[str, Any]:
    return {
        "id": sale.id,
        "shift_id": sale.shift_id,
        "pay_method": sale.pay_method,
        "seat": sale.seat,
        "note": sale.note,
        "total": sale.total,
        "cashier": sale.cashier,
        "sold_at": iso(sale.sold_at),
        "items": [pos_item_to_dict(i) for i in (items or [])],
    }
