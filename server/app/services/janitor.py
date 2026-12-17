"""Background jobs that run inside the server process (started from main.lifespan).

- expire_due_sessions: closes sessions whose time is up (the agent locks itself
  at the same moment; this keeps the database and the dashboards in step).
- refresh_presence: marks PCs offline when heartbeats stop, drops dead links.
- maintenance: prunes the event log.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import timedelta

from sqlalchemy import delete, select
from sqlalchemy.orm import selectinload

from ..config import settings
from ..models import DEVICE_TYPE_PC, PC, PCEvent, SESSION_ACTIVE, STATUS_OFFLINE, Session, TVPairing, utcnow
from ..realtime import manager
from ..serializers import iso, session_to_dict
from . import pcs as pc_service
from . import plugs as plug_service
from . import sessions as session_service

log = logging.getLogger("warnet.janitor")


class Janitor:
    def __init__(self) -> None:
        self._tasks: list[asyncio.Task] = []

    def start(self) -> None:
        self._tasks = [
            asyncio.create_task(self._loop(self.expire_due_sessions, 1.0), name="janitor-expire"),
            asyncio.create_task(self._loop(self.refresh_presence, 1.0), name="janitor-presence"),
            asyncio.create_task(self._loop(self.maintenance, 3600.0), name="janitor-maintenance"),
        ]

    async def stop(self) -> None:
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks = []

    async def _loop(self, job, interval: float) -> None:
        while True:
            try:
                await job()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("Background job %s failed", getattr(job, "__name__", job))
            await asyncio.sleep(interval)

    # --- jobs ----------------------------------------------------------------
    async def expire_due_sessions(self) -> None:
        """Run every second: close active sessions whose expires_at has passed."""
        from ..database import SessionLocal

        now = utcnow()
        ended: list[tuple[Session, PC]] = []
        async with SessionLocal() as db:
            due = (
                await db.scalars(
                    select(Session).where(
                        Session.status == SESSION_ACTIVE,
                        Session.is_open_billing.is_(False),
                        Session.paused_at.is_(None),
                        Session.expires_at <= now,
                    )
                )
            ).all()
            for session in due:
                pc = await pc_service.load_pc(db, session.pc_id)
                # ended_at = the contractual end, so the ledger is not shifted by janitor lag
                session_service._finish(session, pc, now, "expired", ended_at=session.expires_at)
                ended.append((session, pc))
            if due:
                await db.commit()

        if not ended:
            return
        # consoles on a smart plug: the paid time is up, cut the power
        await asyncio.gather(
            *(
                pc_service.notify_agent(pc, {"type": "session_end", "session_id": session.id, "reason": "expired"})
                for session, pc in ended
            ),
            *(
                pc_service.record_event(
                    pc.id, "session_expired", {"session": session.id, "online": pc_service.is_online(pc, now)}
                )
                for session, pc in ended
            ),
            *(
                plug_service.handle_power_for_session(pc, session_active=False)
                for _session, pc in ended
            ),
        )
        for session, pc in ended:
            await pc_service.broadcast_message(
                {"type": "session", "event": "ended", "reason": "expired", "session": session_to_dict(session, now)}
            )
            await pc_service.broadcast_pc(pc, now)

    async def refresh_presence(self) -> None:
        """Run every second: PCs without a live agent link become offline after the grace period."""
        from ..database import SessionLocal

        now = utcnow()
        changed: list[PC] = []
        async with SessionLocal() as db:
            # Only agent units (device_type 'pc') have a link/heartbeat to lose.
            # ps/tv seats are always "online" — exclude them so they are never marked offline.
            pcs = (
                await db.scalars(
                    select(PC)
                    .where(PC.status != STATUS_OFFLINE, PC.device_type == DEVICE_TYPE_PC)
                    .options(selectinload(PC.current_session))
                )
            ).all()
            for pc in pcs:
                if manager.get(pc.id) is None:
                    last_seen = pc.last_seen_at or pc.updated_at or now
                    gone_for = (now - last_seen).total_seconds()
                    # right after a server start (never seen) or after the grace period
                    if pc.last_seen_at is None or gone_for >= settings.offline_grace_seconds:
                        self._mark_offline(pc)
                        changed.append(pc)
                elif pc.last_seen_at is not None and (now - pc.last_seen_at).total_seconds() > settings.offline_after_seconds:
                    self._mark_offline(pc)  # link exists but no heartbeats: half-open socket
                    changed.append(pc)
            if changed:
                await db.commit()

        for pc in changed:
            await pc_service.record_event(
                pc.id, "agent_offline", {"last_seen_at": iso(pc.last_seen_at)}
            )
            await pc_service.broadcast_pc(pc, now)

        # Half-open sockets: the agent stopped sending heartbeats but TCP never closed.
        for link in list(manager.links.values()):
            if link.idle_seconds > settings.stale_link_seconds:
                log.warning("PC %s: closing stale agent connection (idle %.0fs)", link.pc_id, link.idle_seconds)
                await pc_service.record_event(link.pc_id, "stale_link_closed", {"idle_seconds": int(link.idle_seconds)})
                await link.close(4002, "no heartbeats")

    @staticmethod
    def _mark_offline(pc: PC) -> None:
        pc.status = STATUS_OFFLINE
        pc.active_window = None
        pc.active_app = None
        pc.agent_locked = None

    async def maintenance(self) -> None:
        """Delete old events and expired TV pairing codes so the tables cannot grow without bound."""
        from ..database import SessionLocal

        now = utcnow()
        cutoff = now - timedelta(days=settings.event_retention_days)
        async with SessionLocal() as db:
            result = await db.execute(delete(PCEvent).where(PCEvent.created_at < cutoff))
            await db.execute(delete(TVPairing).where(TVPairing.expires_at <= now))
            await db.commit()
        if result.rowcount:
            log.info("Pruned %s PC events older than %s days", result.rowcount, settings.event_retention_days)


janitor = Janitor()
