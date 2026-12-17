"""Picks the user interface: the Tkinter kiosk screens on a PC with a desktop,
otherwise the headless one that only logs state changes."""
from __future__ import annotations

import logging
import os
import sys

from ..config import AgentConfig
from ..host.base import PlatformBase
from ..state import AgentState
from .base import NullInterface, UiProtocol

log = logging.getLogger("warnet.agent.ui")


def has_desktop() -> bool:
    """Windows always has a window station for the interactive user; elsewhere a display is needed."""
    if sys.platform == "win32":
        return True
    return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def create_ui(config: AgentConfig, state: AgentState, host: PlatformBase) -> UiProtocol:
    """Build and start the interface.  Falls back to headless (and says so loudly) when
    the lock screen cannot be created; the caller then knows not to block the keyboard,
    because a blocked PC without a lock screen looks like a frozen machine."""
    if config.headless or not has_desktop():
        ui = NullInterface(state, host)
        ui.start()
        return ui
    try:
        host.prepare_gui()
        from .tkinter_ui import TkInterface

        ui = TkInterface(state, host, show_overlay=config.show_time_overlay)
        ui.start()
        return ui
    except Exception as exc:
        log.error("the lock screen cannot be shown (%s): %s", type(exc).__name__, exc)
        try:
            ui.close()
        except Exception:
            pass
        fallback = NullInterface(state, host)
        fallback.start()
        return fallback
