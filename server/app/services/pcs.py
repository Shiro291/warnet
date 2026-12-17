"""PC presence, status derivation, snapshots, command delivery and event log."""
from __future__ import annotations

import json
import logging
import re
from datetime import datetime
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..config import settings
from ..errors import AppError
from ..models import (
    DEVICE_TYPE_PC,
    STATUS_AVAILABLE,
    STATUS_IN_USE,
    STATUS_OFFLINE,
    PC,
    PCEvent,
    Session,
    utcnow,
)
from ..realtime import CommandFailed, LinkClosed, manager
from ..serializers import pc_to_dict

log = logging.getLogger("warnet.pcs")


# --- helpers -----------------------------------------------------------------
def remaining_seconds(expires_at: datetime, now: datetime | None = None) -> int:
    return max(0, int((expires_at - (now or utcnow())).total_seconds()))


def is_online(pc: PC, now: datetime | None = None) -> bool:
    """Online = an agent WebSocket is registered and its last heartbeat is fresh.

    ps/tv units have no agent at all, so they are considered always online —
    they are seats the cashier sells time on, not machines we can talk to.
    """
    if getattr(pc, "device_type", DEVICE_TYPE_PC) != DEVICE_TYPE_PC:
        return True
    if manager.get(pc.id) is None:
        return False
    if pc.last_seen_at is None:  # just connected, first heartbeat not yet arrived
        return True
    return ((now or utcnow()) - pc.last_seen_at).total_seconds() <= settings.offline_after_seconds


def effective_session(pc: PC, now: datetime | None = None) -> Session | None:
    """The session that currently gives the PC time, or None (no session / already expired)."""
    session = pc.current_session
    if session is None or session.status != "active":
        return None
    if session.is_open_billing or session.paused_at is not None:
        return session
    if session.expires_at <= (now or utcnow()):
        return None
    return session


def derive_status(pc: PC, now: datetime | None = None) -> str:
    if not is_online(pc, now):
        return STATUS_OFFLINE
    return STATUS_IN_USE if effective_session(pc, now) is not None else STATUS_AVAILABLE


def clean_agent_text(value: Any, limit: int = 255) -> str | None:
    if value is None:
        return None
    text = str(value).replace("\x00", "").strip()
    return text[:limit] or None


def is_agent_unit(pc: PC) -> bool:
    """True for units that actually run the lock-screen agent (device_type == 'pc')."""
    return getattr(pc, "device_type", DEVICE_TYPE_PC) == DEVICE_TYPE_PC


def apply_agent_state(pc: PC, state: Any, now: datetime | None = None) -> None:
    """Take the lock/activity fields from a heartbeat or an agent's acknowledgement, so the
    dashboard shows the result of a command right away instead of at the next heartbeat."""
    if not isinstance(state, dict) or not is_agent_unit(pc):
        return
    locked = state.get("locked")
    if isinstance(locked, bool):
        pc.agent_locked = locked
    if pc.agent_locked:  # a locked agent reports no activity (hooks see none)
        pc.active_window = pc.active_app = None
    else:
        pc.active_window = clean_agent_text(state.get("active_window"))
        pc.active_app = clean_agent_text(state.get("active_app"))
    pc.status = derive_status(pc, now)


def natural_key(name: str) -> list[tuple[int, Any]]:
    """Sort key putting PC 2 before PC 10."""
    return [(0, int(part)) if part.isdigit() else (1, part.lower()) for part in re.split(r"(\d+)", name)]


async def load_pc(db: AsyncSession, pc_id: int) -> PC:
    pc = await db.get(PC, pc_id, options=(selectinload(PC.current_session),))
    if pc is None:
        raise AppError(404, "pc_not_found", f"PC #{pc_id} does not exist.")
    return pc


async def load_session_with_pc(db: AsyncSession, session_id: int) -> tuple[Session, PC]:
    session = await db.get(Session, session_id)
    if session is None:
        raise AppError(404, "session_not_found", f"Session #{session_id} does not exist.")
    pc = await load_pc(db, session.pc_id)
    return session, pc


async def list_pcs(db: AsyncSession, include_hidden: bool = False) -> list[PC]:
    stmt = select(PC).options(selectinload(PC.current_session)).order_by(PC.sort_order, PC.name)
    if not include_hidden:
        stmt = stmt.where(PC.is_hidden.is_(False))
    pcs = list((await db.scalars(stmt)).all())
    pcs.sort(key=lambda p: (p.sort_order, natural_key(p.name), p.name))
    return pcs


async def mark_all_offline(db: AsyncSession) -> None:
    await db.execute(
        update(PC)
        .where(PC.status != STATUS_OFFLINE)
        .values(status=STATUS_OFFLINE, active_window=None, active_app=None, agent_locked=None)
    )


# --- admin push --------------------------------------------------------------
async def broadcast_message(message: dict[str, Any]) -> None:
    await manager.send_to_admins(message)


async def broadcast_pc(pc: PC, now: datetime | None = None) -> dict[str, Any]:
    snapshot = pc_to_dict(pc, now)
    await manager.send_to_admins({"type": "pc", "pc": snapshot})
    return snapshot


async def push_pc(pc_id: int) -> dict[str, Any]:
    """Reload one PC and push it to the dashboards (used after commit).

    Reloads in a fresh session so lazy relationships are always loaded.
    """
    from ..database import SessionLocal  # local import avoids a circular import

    async with SessionLocal() as db:
        pc = await load_pc(db, pc_id)
        return await broadcast_pc(pc)


# --- events ------------------------------------------------------------------
async def record_event(pc_id: int, event_type: str, detail: Any = None) -> None:
    """Append to the per-PC audit trail in its own transaction (survives rollbacks)."""
    from ..database import SessionLocal

    if not isinstance(detail, str):
        detail = json.dumps(detail, default=str)
    try:
        async with SessionLocal() as db:
            db.add(PCEvent(pc_id=pc_id, event_type=event_type, detail=(detail or "")[:2000]))
            await db.commit()
    except Exception:  # never let logging break a user action
        log.exception("Could not record event %s for PC %s", event_type, pc_id)


async def recent_events(db: AsyncSession, pc_id: int, limit: int = 30) -> list[PCEvent]:
    stmt = (
        select(PCEvent)
        .where(PCEvent.pc_id == pc_id)
        .order_by(PCEvent.created_at.desc(), PCEvent.id.desc())
        .limit(limit)
    )
    return list((await db.scalars(stmt)).all())


# --- command delivery --------------------------------------------------------
async def call_agent(pc: PC, message: dict[str, Any], timeout: float | None = None) -> dict[str, Any]:
    """Send a command to the agent and wait for its acknowledgement.

    Raises AppError with a user-facing message when the PC is offline, the
    link drops mid-command, the agent stays silent or reports a failure.
    """
    timeout = settings.command_timeout_seconds if timeout is None else timeout
    link = manager.get(pc.id)
    if link is None:
        raise AppError(409, "pc_offline", f"{pc.name} is offline and cannot receive commands.")
    try:
        reply = await link.call(message, timeout)
    except LinkClosed:
        raise AppError(502, "pc_disconnected", f"{pc.name} lost its connection while the command was sent.")
    except CommandFailed:
        raise AppError(504, "agent_timeout", f"{pc.name} did not answer within {timeout:.0f} s.")
    if reply.get("ok") is False:
        detail = str(reply.get("error") or "the agent rejected the command")
        raise AppError(502, "agent_error", f"{pc.name} refused the command: {detail}")
    return reply


async def notify_agent(pc: PC, message: dict[str, Any]) -> bool:
    """Best-effort command: returns True when acknowledged, False otherwise (never raises)."""
    try:
        await call_agent(pc, message, timeout=min(3.0, settings.command_timeout_seconds))
        return True
    except AppError:
        return False
