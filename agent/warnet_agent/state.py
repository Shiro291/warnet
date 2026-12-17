"""Agent state shared by the WebSocket client, the watchdog and the lock screen.

The paid time is tracked with a local deadline on the monotonic clock, so changing
the PC's wall clock (or a clock that is simply wrong) can neither shorten nor
lengthen a session.  The server is the source of truth: after every connection it
sends a ``sync`` with the session the agent must apply, and every heartbeat answer
carries the server's remaining time, which re-anchors the local deadline whenever
the two disagree by more than a few seconds.
"""
from __future__ import annotations

import json
import logging
import threading
import time
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

log = logging.getLogger("warnet.agent.state")

STATE_FILENAME = "session.json"
REANCHOR_TOLERANCE_SECONDS = 3.0
WARN_5_MINUTES_SECONDS = 300.0
WARN_1_MINUTE_SECONDS = 60.0


def parse_iso_utc(value: Any) -> datetime | None:
    """Parse an ISO-8601 timestamp from the server (always UTC) into an aware datetime."""
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


@dataclass
class Session:
    """One paid session as applied on this PC."""

    id: int
    tier: str
    minutes_total: int
    total_paid: int
    started_at: str | None
    expires_at: str | None  # server wall clock, only used to survive an agent restart
    deadline: float = 0.0  # time.monotonic() value at which the paid time is used up
    expired_reported: bool = False
    warned_5_minutes: bool = False
    warned_1_minute: bool = False
    restored: bool = False  # recovered from disk after a restart (not confirmed by the server yet)

    def remaining(self) -> float:
        return max(0.0, self.deadline - time.monotonic())

    def reanchor(self, remaining: float) -> None:
        self.deadline = time.monotonic() + max(0.0, remaining)


class AgentState:
    """Thread-safe holder of everything the agent knows. Pure data: the client decides
    what a change means for the lock screen."""

    def __init__(self, data_dir: Path, identity: str) -> None:
        self._lock = threading.RLock()
        self.data_dir = data_dir
        self.identity = identity
        self.pc_name = identity
        self.cafe_name = ""
        self.session: Session | None = None
        self.locked = True
        self.lock_reason = "startup"
        self.lock_message = ""
        self.connected = False
        self.server_url = ""
        self.last_rx = 0.0  # monotonic time of the last message from the server
        self.heartbeat_interval = 5.0
        self.active_window: str | None = None
        self.active_app: str | None = None
        self.last_error: str | None = None
        self.shutting_down = False
        self.event_counters: dict[str, int] = {}

    # --- session -----------------------------------------------------------
    def apply_session(
        self,
        payload: dict[str, Any],
        remaining: float,
        *,
        restored: bool = False,
        keep_warnings: bool = False,
    ) -> Session:
        """Start or replace the session from a server payload (remaining in seconds)."""
        session = Session(
            id=int(payload.get("id") or 0),
            tier=str(payload.get("tier") or "Session"),
            minutes_total=int(payload.get("total_minutes") or 0),
            total_paid=int(payload.get("total_paid") or 0),
            started_at=payload.get("started_at"),
            expires_at=payload.get("expires_at"),
            deadline=time.monotonic() + max(0.0, remaining),
            restored=restored,
            # A warning for a threshold that is already crossed when the session begins
            # ("5 minutes remaining" right after selling 3 minutes) would only confuse.
            warned_5_minutes=remaining <= WARN_5_MINUTES_SECONDS,
            warned_1_minute=remaining <= WARN_1_MINUTE_SECONDS,
        )
        with self._lock:
            previous = self.session
            if keep_warnings and previous is not None and previous.id == session.id:
                # "add time" on the same session: a warning that was already shown stays shown
                session.warned_5_minutes = previous.warned_5_minutes
                session.warned_1_minute = previous.warned_1_minute
            self.session = session
            self.save()
            return session

    def clear_session(self) -> Session | None:
        with self._lock:
            session, self.session = self.session, None
            self.save()
            return session

    def reanchor(self, session_id: int, remaining: float) -> bool:
        """Follow the server's remaining time when the local timer drifted (sleep, resume,
        a late "add time"). True when the deadline was moved."""
        with self._lock:
            session = self.session
            if session is None or session.id != session_id:
                return False
            if abs(session.remaining() - max(0.0, remaining)) <= REANCHOR_TOLERANCE_SECONDS:
                return False
            log.info(
                "session %s: local timer re-anchored to the server (%.0f s instead of %.0f s)",
                session.id,
                remaining,
                session.remaining(),
            )
            session.reanchor(remaining)
            return True

    def remaining_seconds(self) -> float | None:
        with self._lock:
            return None if self.session is None else self.session.remaining()

    def is_expired(self) -> bool:
        with self._lock:
            session = self.session
            return session is not None and not session.expired_reported and session.remaining() <= 0.0

    def mark_expired(self) -> Session | None:
        """Claim the expiry once (so it is handled exactly one time) or return None while
        paid time is left."""
        with self._lock:
            session = self.session
            if session is None or session.expired_reported or session.remaining() > 0.0:
                return None
            session.expired_reported = True
            return session

    # --- lock / connection / activity ----------------------------------------
    def set_locked(self, locked: bool, reason: str = "", message: str = "") -> None:
        with self._lock:
            self.locked, self.lock_reason, self.lock_message = locked, reason, message

    def set_connection(self, connected: bool) -> None:
        with self._lock:
            self.connected = connected
            if connected:
                self.last_rx = time.monotonic()

    def note_rx(self) -> None:
        with self._lock:
            self.last_rx = time.monotonic()

    def seconds_since_rx(self) -> float:
        with self._lock:
            return time.monotonic() - self.last_rx

    def set_activity(self, active_window: str | None, active_app: str | None) -> None:
        with self._lock:
            self.active_window, self.active_app = active_window, active_app

    def set_identity(self, pc_name: str | None, cafe_name: str | None, heartbeat_interval: float | None) -> None:
        with self._lock:
            if pc_name:
                self.pc_name = str(pc_name)[:64]
            if cafe_name is not None:
                self.cafe_name = str(cafe_name)[:64]
            if isinstance(heartbeat_interval, (int, float)) and heartbeat_interval > 0:
                self.heartbeat_interval = float(heartbeat_interval)

    def summary(self) -> dict[str, Any]:
        """Small JSON-safe snapshot, used in acks, heartbeats, the log and ``doctor``."""
        with self._lock:
            session = self.session
            return {
                "pc_name": self.pc_name,
                "locked": self.locked,
                "lock_reason": self.lock_reason,
                "connected": self.connected,
                "session_id": session.id if session else None,
                "tier": session.tier if session else None,
                "remaining_seconds": round(session.remaining(), 1) if session else None,
                "active_window": self.active_window,
                "active_app": self.active_app,
                "restored_session": bool(session and session.restored),
            }

    # --- persistence ---------------------------------------------------------
    @property
    def state_file(self) -> Path:
        return self.data_dir / STATE_FILENAME

    def save(self) -> None:
        """Persist the running session so a restart while the server is unreachable does not
        lock out a paying customer. Called with the lock held."""
        session = self.session
        if session is None:
            try:
                self.state_file.unlink(missing_ok=True)
            except OSError:
                pass
            return
        payload = asdict(session)
        payload.pop("deadline", None)  # monotonic values are meaningless in another process
        try:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            temporary = self.state_file.with_suffix(".tmp")
            temporary.write_text(json.dumps(payload), encoding="utf-8")
            temporary.replace(self.state_file)
        except OSError as exc:
            log.warning("cannot save the session state: %s", exc)

    def restore(self) -> Session | None:
        """Recover the session saved by the previous run, if its paid time has not run out.

        Only the wall clock is available here, so this is an approximation until the
        server confirms it with a ``sync``; anything unusable is deleted.
        """
        try:
            payload = json.loads(self.state_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        expires_at = parse_iso_utc(payload.get("expires_at"))
        if not payload.get("id") or expires_at is None:
            self._discard()
            return None
        remaining = (expires_at - datetime.now(timezone.utc)).total_seconds()
        if remaining <= 5:
            self._discard()
            return None
        session = Session(
            id=int(payload["id"]),
            tier=str(payload.get("tier") or "Session"),
            minutes_total=int(payload.get("minutes_total") or 0),
            total_paid=int(payload.get("total_paid") or 0),
            started_at=payload.get("started_at"),
            expires_at=payload.get("expires_at"),
            deadline=time.monotonic() + remaining,
            restored=True,
            warned_5_minutes=remaining <= WARN_5_MINUTES_SECONDS,
            warned_1_minute=remaining <= WARN_1_MINUTE_SECONDS,
        )
        with self._lock:
            self.session = session
        log.warning(
            "server not reached yet: continuing session %s (%s) from the saved state, %.0f s left",
            session.id,
            session.tier,
            remaining,
        )
        return session

    def confirm_restored(self) -> None:
        with self._lock:
            if self.session is not None and self.session.restored:
                self.session.restored = False
                self.save()

    def _discard(self) -> None:
        with self._lock:
            self.session = None
            self.save()
