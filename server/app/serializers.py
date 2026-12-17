"""Functions that turn model rows into the JSON dicts sent over REST and WebSocket."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from .models import PC, Pricing, Session, Transaction, User, utcnow


def iso(value: datetime | None) -> str | None:
    """Naive UTC datetime -> ISO-8601 string with a trailing Z."""
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")


def session_to_dict(session: Session, now: datetime | None = None) -> dict[str, Any]:
    remaining = 0
    if session.status == "active":
        remaining = max(0, int((session.expires_at - (now or utcnow())).total_seconds()))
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
        "session": session_to_dict(session, now) if session is not None else None,
        "remaining_seconds": max(0, int((session.expires_at - now).total_seconds())) if session else 0,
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
        "sold_at": iso(tx.sold_at),
        "cashier": tx.cashier,
        "note": tx.note,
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
        "is_active": user.is_active,
        "last_login_at": iso(user.last_login_at),
    }
