"""Interfaces of the agent UI and the texts they show.

Two implementations exist: the Tkinter kiosk screens (lock screen + "time left"
overlay) for PCs with a desktop, and a headless one that only logs state changes
(testing, servers).  Both read everything they display from ``AgentState``, so the
client never has to talk to Tk from another thread.
"""
from __future__ import annotations

import logging
import threading
from typing import Any, Protocol

from ..host.base import PlatformBase
from ..state import AgentState

log = logging.getLogger("warnet.agent.ui")


class UiProtocol(Protocol):
    """What the client and the entry point may call.  ``start``/``run``/``close`` belong to
    the main thread; ``quit`` and ``toast`` are safe from any thread."""

    name: str

    def start(self) -> None: ...

    def run(self) -> None: ...

    def quit(self) -> None: ...

    def close(self) -> None: ...

    def toast(self, text: str, seconds: int = 6) -> None: ...


# lock reason -> (headline, explanation) on the lock screen
LOCK_TEXT: dict[str, tuple[str, str]] = {
    "startup": ("Starting up", "This PC is connecting to the server. One moment, please."),
    "no_session": ("PC LOCKED", "No active session. Please ask the cashier to start your session."),
    "expired": ("TIME IS UP", "Your paid time has run out. Please ask the cashier to add more time."),
    "ended": ("SESSION ENDED", "This session was closed. Please ask the cashier to start a new one."),
    "admin": ("LOCKED BY ADMIN", "This PC was locked by the administrator. Please call the staff."),
    "shutdown": ("SHUTTING DOWN", "This PC is about to shut down."),
    "error": ("LOCKED", "A problem occurred on this PC. Please call the staff."),
}

DEFAULT_LOCK_TEXT = ("PC LOCKED", "This PC is locked. Please ask the cashier for help.")


def lock_text(reason: str) -> tuple[str, str]:
    return LOCK_TEXT.get(reason, DEFAULT_LOCK_TEXT)


def format_remaining(seconds: float | None) -> str:
    """01:23:45"""
    total = max(0, int(seconds or 0))
    hours, rest = divmod(total, 3600)
    minutes, secs = divmod(rest, 60)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}"


class NullInterface:
    """No windows: state transitions are written to the log."""

    name = "headless"

    def __init__(self, state: AgentState, platform: PlatformBase) -> None:
        self.state = state
        self.platform = platform
        self._stop = threading.Event()
        self._seen: dict[str, Any] = {}

    def start(self) -> None:
        self._log_change(force=True)

    def run(self) -> None:
        while not self._stop.wait(0.5):
            self._log_change()

    def quit(self) -> None:
        self._stop.set()

    def close(self) -> None:
        self._stop.set()

    def toast(self, text: str, seconds: int = 6) -> None:
        log.info("toast: %s", text)

    def _log_change(self, force: bool = False) -> None:
        summary = self.state.summary()
        keys = ("locked", "lock_reason", "connected", "session_id", "tier", "restored_session")
        shown = {key: summary[key] for key in keys}
        if force or shown != self._seen:
            log.info(
                "%s | %s | session %s (%s) | server %s",
                "LOCKED" if shown["locked"] else "UNLOCKED",
                shown["lock_reason"] or "-",
                shown["session_id"] or "-",
                shown["tier"] or "-",
                "connected" if shown["connected"] else "reconnecting",
            )
            self._seen = shown
