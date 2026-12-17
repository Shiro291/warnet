"""Session lifecycle: start (unlock), add time, end (lock), force lock, shutdown."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from ..errors import AppError
from ..models import (
    PAY_TUNAI,
    SESSION_ACTIVE,
    SESSION_ENDED,
    STATUS_IN_USE,
    PC,
    Session,
    Transaction,
    User,
    utcnow,
)
from ..serializers import pc_to_dict, session_to_dict, transaction_to_dict
from . import pcs as pc_service
from . import plugs as plug_service
from . import pricing
from . import shifts as shift_service

log = logging.getLogger("warnet.sessions")


def _new_transaction(
    *,
    session: Session,
    pc: PC,
    kind: str,
    tier_name: str,
    price_per_hour: int,
    start_time: datetime,
    end_time: datetime,
    minutes: int,
    amount: int,
    note: str | None,
    user: User | None,
    shift_id: int | None = None,
    pay_method: str = PAY_TUNAI,
) -> Transaction:
    return Transaction(
        pc_id=pc.id,
        pc_name=pc.name,
        session_id=session.id,
        kind=kind,
        tier=tier_name,
        price_per_hour=price_per_hour,
        start_time=start_time,
        end_time=end_time,
        duration_minutes=minutes,
        amount_paid=amount,
        pay_method=pay_method,
        shift_id=shift_id,
        sold_at=utcnow(),
        cashier=user.username if user else None,
        note=note,
    )


def _finish(session: Session, pc: PC, now: datetime, reason: str, ended_at: datetime | None = None) -> None:
    """Close a session and clear the PC pointer (caller commits)."""
    session.status = SESSION_ENDED
    session.ended_at = ended_at or now
    session.end_reason = reason
    if pc.current_session_id == session.id:
        pc.current_session = None
    pc.status = pc_service.derive_status(pc, now)


async def start_session(
    db: AsyncSession, pc_id: int, tier_id: int | None, minutes: int, note: str | None, user: User,
    pay_method: str = PAY_TUNAI,
) -> dict:
    """Sell `minutes` on a unit, unlock it (agent units only) and write the ledger row.

    Agent units (device_type 'pc'): rows are committed first and removed again if the
    agent never confirms the unlock, so nobody is charged for a session that never started.
    ps/tv units have no agent: the sale is simply recorded — the cashier watches the
    countdown and gets an alarm when the time is up.
    """
    minutes = pricing.validate_minutes(minutes)
    now = utcnow()
    pc = await pc_service.load_pc(db, pc_id)
    if pc.is_hidden:
        raise AppError(409, "pc_hidden", f"{pc.name} is archived and cannot start a session.")
    if not pc_service.is_agent_unit(pc) and not pc_service.is_online(pc, now):
        raise AppError(409, "pc_offline", f"{pc.name} is offline and cannot be unlocked.")
    if pc_service.effective_session(pc, now) is not None:
        raise AppError(409, "already_in_session", f"{pc.name} already has an active session.")

    tier = await pricing.get_tier(db, tier_id) if tier_id is not None else None
    tier_name = tier.tier_name if tier else "Free"
    price_per_hour = tier.price_per_hour if tier else 0
    kind = "sale" if tier else "free"
    amount = pricing.compute_price(price_per_hour, minutes)
    expires_at = now + timedelta(minutes=minutes)
    shift = await shift_service.get_active_shift(db)

    session = Session(
        pc_id=pc.id,
        tier_id=tier.id if tier else None,
        tier_name=tier_name,
        status=SESSION_ACTIVE,
        started_at=now,
        expires_at=expires_at,
        minutes_purchased=minutes,
        total_paid=amount,
        created_by=user.id,
        cashier=user.username,
    )
    db.add(session)
    await db.flush()
    transaction = _new_transaction(
        session=session, pc=pc, kind=kind, tier_name=tier_name, price_per_hour=price_per_hour,
        start_time=now, end_time=expires_at, minutes=minutes, amount=amount, note=note, user=user,
        shift_id=shift.id if shift else None, pay_method=pay_method,
    )
    db.add(transaction)
    await db.flush()
    pc.current_session = session
    pc.status = STATUS_IN_USE
    await db.commit()

    command = {"type": "session_start", "session": session_to_dict(session, now)}
    if not pc_service.is_agent_unit(pc):
        # ps/tv: no agent to confirm the unlock — the session stands on the ledger alone.
        await pc_service.record_event(
            pc.id, "session_started", {"session": session.id, "tier": tier_name, "minutes": minutes, "amount": amount, "device_type": pc.device_type}
        )
        # a unit on a smart plug gets its power back the moment time is sold
        await plug_service.handle_power_for_session(pc, session_active=True)
        await pc_service.broadcast_message(
            {"type": "transaction", "event": "created", "transaction": transaction_to_dict(transaction)}
        )
        await pc_service.broadcast_message({"type": "session", "event": "started", "session": session_to_dict(session)})
        await pc_service.broadcast_pc(pc)
        return {
            "session": session_to_dict(session),
            "transaction": transaction_to_dict(transaction),
            "agent_state": None,
        }
    try:
        reply = await pc_service.call_agent(pc, command)
    except AppError as exc:
        # The agent did not confirm: undo the sale and let the admin retry.
        session.status = SESSION_ENDED
        session.ended_at = utcnow()
        session.end_reason = "start_failed"
        pc.current_session = None
        pc.status = pc_service.derive_status(pc)
        await db.delete(transaction)
        await db.commit()
        await pc_service.record_event(pc.id, "session_start_failed", {"error": exc.code, "message": exc.message})
        await pc_service.broadcast_pc(pc)
        raise AppError(exc.status_code, exc.code, f"{pc.name} did not confirm the unlock - nothing was charged. {exc.message}")

    pc_service.apply_agent_state(pc, reply.get("state"), now)
    await db.commit()
    await pc_service.record_event(
        pc.id, "session_started", {"session": session.id, "tier": tier_name, "minutes": minutes, "amount": amount}
    )
    await pc_service.broadcast_message(
        {"type": "transaction", "event": "created", "transaction": transaction_to_dict(transaction)}
    )
    await pc_service.broadcast_message({"type": "session", "event": "started", "session": session_to_dict(session)})
    await pc_service.broadcast_pc(pc)
    return {
        "session": session_to_dict(session),
        "transaction": transaction_to_dict(transaction),
        "agent_state": reply.get("state"),
    }


async def extend_session(
    db: AsyncSession, session_id: int, minutes: int, tier_id: int | None, note: str | None, user: User,
    pay_method: str = PAY_TUNAI,
) -> dict:
    """Add time to the running session; the new expiry is pushed to the agent."""
    minutes = pricing.validate_minutes(minutes)
    now = utcnow()
    session, pc = await pc_service.load_session_with_pc(db, session_id)
    if session.status != SESSION_ACTIVE or pc.current_session_id != session.id or session.expires_at <= now:
        raise AppError(409, "session_not_active", "This session has already ended - start a new one instead.")

    tier = await pricing.get_tier(db, tier_id) if tier_id is not None else (
        await pricing.get_tier(db, session.tier_id, active_only=False) if session.tier_id else None
    )
    tier_name = tier.tier_name if tier else (session.tier_name or "Free")
    price_per_hour = tier.price_per_hour if tier else 0
    amount = pricing.compute_price(price_per_hour, minutes)
    old_expiry = session.expires_at
    session.expires_at = old_expiry + timedelta(minutes=minutes)
    session.minutes_added += minutes
    session.total_paid += amount
    shift = await shift_service.get_active_shift(db)
    transaction = _new_transaction(
        session=session, pc=pc, kind="add_time", tier_name=tier_name, price_per_hour=price_per_hour,
        start_time=old_expiry, end_time=session.expires_at, minutes=minutes, amount=amount, note=note, user=user,
        shift_id=shift.id if shift else None, pay_method=pay_method,
    )
    db.add(transaction)
    await db.flush()
    pc.status = pc_service.derive_status(pc, now)
    await db.commit()

    # The sale is final. If the agent is unreachable the dashboard is warned and
    # the new expiry is delivered on the next heartbeat/reconnect (state sync).
    delivered = await pc_service.notify_agent(
        pc, {"type": "session_extend", "session": session_to_dict(session), "added_minutes": minutes}
    )
    await pc_service.record_event(
        pc.id, "time_added", {"session": session.id, "minutes": minutes, "amount": amount, "delivered": delivered}
    )
    if not delivered:
        await pc_service.record_event(pc.id, "command_pending", {"command": "session_extend", "session": session.id})
    await pc_service.broadcast_message(
        {"type": "transaction", "event": "created", "transaction": transaction_to_dict(transaction)}
    )
    await pc_service.broadcast_message({"type": "session", "event": "extended", "session": session_to_dict(session)})
    await pc_service.broadcast_pc(pc)
    return {
        "session": session_to_dict(session),
        "transaction": transaction_to_dict(transaction),
        "delivered": delivered,
    }


async def end_session(db: AsyncSession, session_id: int, reason: str, user: User | None = None) -> dict:
    """Close the session now (admin lock or expiry) and tell the agent to lock."""
    now = utcnow()
    session, pc = await pc_service.load_session_with_pc(db, session_id)
    if session.status != SESSION_ACTIVE:
        raise AppError(409, "session_not_active", "This session has already ended.")
    _finish(session, pc, now, reason)
    await db.commit()

    delivered = await pc_service.notify_agent(
        pc, {"type": "session_end", "session_id": session.id, "reason": reason}
    ) if pc_service.is_agent_unit(pc) else False
    if not pc_service.is_agent_unit(pc) and pc.plug_url:
        # console on a smart plug: power off when the session is over
        # (handled here for admin ends; the janitor does it for expiry)
        await plug_service.handle_power_for_session(pc, session_active=False)
    await pc_service.record_event(
        pc.id, "session_ended", {"session": session.id, "reason": reason, "delivered": delivered}
    )
    await pc_service.broadcast_message(
        {"type": "session", "event": "ended", "reason": reason, "session": session_to_dict(session, now)}
    )
    await pc_service.broadcast_pc(pc, now)
    return {"session": session_to_dict(session, now), "delivered": delivered}


async def force_lock(db: AsyncSession, pc_id: int, user: User | None = None) -> dict:
    """Lock a unit immediately: ends its session (if any) and sends the lock command.

    ps/tv units have no agent, so this only ends the session (the cashier handles the rest).
    """
    now = utcnow()
    pc = await pc_service.load_pc(db, pc_id)
    if pc_service.is_agent_unit(pc) and not pc_service.is_online(pc, now):
        raise AppError(409, "pc_offline", f"{pc.name} is offline and cannot be locked remotely.")
    current = pc_service.effective_session(pc, now)
    ended = None
    if current is not None:
        _finish(current, pc, now, "admin_lock")
        ended = current
        await db.commit()

    if not pc_service.is_agent_unit(pc):
        await pc_service.record_event(pc.id, "locked_by_admin", {"session": ended.id if ended else None, "device_type": pc.device_type})
        # console on a smart plug: the cashier ended it, cut the power too
        await plug_service.handle_power_for_session(pc, session_active=False)
        if ended is not None:
            await pc_service.broadcast_message(
                {"type": "session", "event": "ended", "reason": "admin_lock", "session": session_to_dict(ended, now)}
            )
        await pc_service.broadcast_pc(pc, now)
        return {"pc": pc_to_dict(pc, now), "agent_state": None, "session_ended": ended is not None}

    reply = await pc_service.call_agent(pc, {"type": "lock", "reason": "admin"})
    pc_service.apply_agent_state(pc, reply.get("state"), now)
    await db.commit()
    await pc_service.record_event(pc.id, "locked_by_admin", {"session": ended.id if ended else None})
    if ended is not None:
        await pc_service.broadcast_message(
            {"type": "session", "event": "ended", "reason": "admin_lock", "session": session_to_dict(ended, now)}
        )
    await pc_service.broadcast_pc(pc, now)
    return {"pc": pc_to_dict(pc, now), "agent_state": reply.get("state"), "session_ended": ended is not None}


async def shutdown_pc(
    db: AsyncSession, pc_id: int, delay_seconds: int, restart: bool, message: str, user: User | None = None
) -> dict:
    """Remote shutdown/restart of Windows; an active session is closed first."""
    pc = await pc_service.load_pc(db, pc_id)
    if not pc_service.is_agent_unit(pc):
        raise AppError(409, "not_agent_unit", f"{pc.name} is a {pc.device_type.upper()} unit without an agent — shut it off at the wall / smart plug.")
    if not pc_service.is_online(pc):
        raise AppError(409, "pc_offline", f"{pc.name} is offline and cannot be shut down.")
    delay = max(0, min(int(delay_seconds), 3600))
    reply = await pc_service.call_agent(
        pc,
        {"type": "shutdown", "delay_seconds": delay, "restart": bool(restart), "message": (message or "")[:200]},
    )
    now = utcnow()
    current = pc_service.effective_session(pc, now)
    if current is not None:
        _finish(current, pc, now, "shutdown")
        await db.commit()
        await pc_service.broadcast_message(
            {"type": "session", "event": "ended", "reason": "shutdown", "session": session_to_dict(current, now)}
        )
    await pc_service.record_event(
        pc.id, "restart_requested" if restart else "shutdown_requested", {"delay_seconds": delay, "message": message}
    )
    await pc_service.broadcast_pc(pc, now)
    return {"status": "scheduled", "delay_seconds": delay, "restart": bool(restart), "agent_state": reply.get("state")}
