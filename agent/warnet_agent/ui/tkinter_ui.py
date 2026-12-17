"""Tkinter kiosk screens: a full-screen lock window and a "time left" overlay.

Rules this code lives by:
- only the main thread touches Tk; other threads go through a queue polled with ``after``;
- the lock window is always-on-top and re-asserts itself (focus loss, un-minimise,
  fullscreen lost) so Alt+Tab, the Win key or a game cannot bury it;
- everything displayed comes from ``AgentState``; toasts are the only queued events.
"""
from __future__ import annotations

import logging
import queue
import threading
import time
from collections import deque
from typing import Any

from .. import __version__, resource_path
from ..host.base import PlatformBase
from ..state import AgentState
from .base import format_remaining, lock_text

log = logging.getLogger("warnet.agent.ui.tk")

BG = "#0b1220"
PANEL = "#101a2c"
TEXT = "#e5e7eb"
MUTED = "#94a3b8"
GREEN = "#22c55e"
AMBER = "#f59e0b"
RED = "#ef4444"

POLL_MS = 60  # queue polling
TICK_MS = 250  # clock / countdown refresh
GUARD_MS = 700  # re-assert the lock window
OVERLAY_W, OVERLAY_H = 316, 92
TOAST_SECONDS = 7

FONT_CANDIDATES = ("Segoe UI", "Segoe UI Variable Text", "Noto Sans", "DejaVu Sans", "Liberation Sans", "Helvetica", "Arial")


def _clamp(value: float, low: float, high: float) -> int:
    return int(max(low, min(high, value)))


class TkInterface:
    name = "tkinter"

    def __init__(self, state: AgentState, platform: PlatformBase, show_overlay: bool = True) -> None:
        self.state = state
        self.platform = platform
        self.show_overlay = show_overlay
        self.ready = threading.Event()  # set once the windows exist
        self._queue: queue.Queue[tuple[str, Any]] = queue.Queue(maxsize=200)
        self._quit = threading.Event()
        self._toasts: deque[tuple[str, float]] = deque()
        self._shown: tuple[bool, str, str] | None = None  # (locked, reason, message) as last displayed
        self._last_status: tuple[bool, str | None, str] | None = None
        self._overlay_visible = False
        self._closing = False
        self._tk = None
        self._root: Any = None
        self._overlay: Any = None
        self._lock_hwnd: int | None = None
        self._overlay_hwnd: int | None = None
        self._alpha_supported = True
        self._fonts: dict[str, Any] = {}
        self._labels: dict[str, Any] = {}
        self._overlay_labels: dict[str, Any] = {}
        self._guard_errors = 0
        self._icon: Any = None

    # --- construction (main thread) ------------------------------------------
    def start(self) -> None:
        import tkinter as tk
        import tkinter.font as tkfont

        self._tk = tk
        root = tk.Tk()
        self._root = root
        root.title("Warnet Agent")
        root.configure(bg=BG)
        root.protocol("WM_DELETE_WINDOW", lambda: None)  # the lock screen has no close button
        root.bind("<FocusOut>", lambda _event: self._schedule_guard(150))
        try:
            self._icon = tk.PhotoImage(file=str(resource_path("warnet.png")))  # kept: Tk needs the reference
            root.iconphoto(True, self._icon)  # also used by toplevels created later
        except Exception as exc:  # no bundled icon: the window still works
            log.debug("no window icon: %s", exc)
        width = max(800, root.winfo_screenwidth())
        self._fonts = {
            "brand": self._font(tkfont, width / 90, "bold"),
            "clock": self._font(tkfont, width / 96),
            "headline": self._font(tkfont, width / 34, "bold"),
            "text": self._font(tkfont, width / 96),
            "status": self._font(tkfont, width / 118),
            "overlay_small": self._font(tkfont, 10),
            "overlay_time": self._font(tkfont, 20, "bold"),
            "overlay_toast": self._font(tkfont, 9),
        }
        wrap = int(width * 0.62)
        self._build_lock_screen(tk, wrap)
        if self.show_overlay:
            self._build_overlay(tk)
        self._register_handles()
        # The state already knows whether this PC must be locked (fail closed at start), so the
        # lock window is up before the keyboard is blocked, not a few ticks later.
        self._sync_state()
        self.ready.set()

    def _font(self, tkfont, size: float, weight: str = "normal"):
        families = set(tkfont.families())
        family = next((name for name in FONT_CANDIDATES if name in families), "TkDefaultFont")
        # negative sizes are pixel sizes: identical whatever the DPI or Tk scaling is
        return tkfont.Font(family=family, size=-_clamp(size, 9, 64), weight=weight)

    def _build_lock_screen(self, tk, wrap: int) -> None:
        root = self._root
        fonts = self._fonts
        margin = int(0.02 * root.winfo_screenwidth())
        root.columnconfigure(0, weight=1)
        root.rowconfigure(1, weight=3)
        root.rowconfigure(3, weight=1)

        header = tk.Frame(root, bg=BG)
        header.grid(row=0, column=0, sticky="ew", padx=margin, pady=18)
        header.columnconfigure(0, weight=1)
        self._labels["brand"] = tk.Label(header, text="", font=fonts["brand"], fg=TEXT, bg=BG, anchor="w")
        self._labels["brand"].grid(row=0, column=0, sticky="w")
        self._labels["clock"] = tk.Label(header, text="", font=fonts["clock"], fg=MUTED, bg=BG, anchor="e")
        self._labels["clock"].grid(row=0, column=1, sticky="e")

        panel = tk.Frame(root, bg=PANEL)
        panel.grid(row=1, column=0, sticky="nsew", padx=int(0.05 * root.winfo_screenwidth()))
        panel.columnconfigure(0, weight=1)
        panel.rowconfigure(0, weight=1)
        panel.rowconfigure(4, weight=2)
        self._labels["headline"] = tk.Label(panel, text="", font=fonts["headline"], fg=TEXT, bg=PANEL)
        self._labels["headline"].grid(row=0, column=0, sticky="s")
        self._labels["explanation"] = tk.Label(panel, text="", font=fonts["text"], fg=MUTED, bg=PANEL, wraplength=wrap, justify="center")
        self._labels["explanation"].grid(row=1, column=0, sticky="n", pady=(14, 0), padx=40)
        self._labels["message"] = tk.Label(panel, text="", font=fonts["text"], fg=AMBER, bg=PANEL, wraplength=wrap, justify="center")
        self._labels["message"].grid(row=2, column=0, sticky="n", pady=(10, 0), padx=40)
        self._labels["status"] = tk.Label(panel, text="", font=fonts["status"], fg=GREEN, bg=PANEL, wraplength=wrap, justify="center")
        self._labels["status"].grid(row=3, column=0, sticky="n", pady=(18, 0), padx=40)

        footer = tk.Frame(root, bg=BG)
        footer.grid(row=3, column=0, sticky="ew", padx=margin, pady=14)
        footer.columnconfigure(0, weight=1)
        self._labels["pc"] = tk.Label(footer, text="", font=fonts["status"], fg=TEXT, bg=BG, anchor="w")
        self._labels["pc"].grid(row=0, column=0, sticky="w")
        self._labels["agent"] = tk.Label(footer, text="", font=fonts["status"], fg=MUTED, bg=BG, anchor="e")
        self._labels["agent"].grid(row=0, column=1, sticky="e")

    def _build_overlay(self, tk) -> None:
        overlay = tk.Toplevel(self._root)
        overlay.overrideredirect(True)  # no title bar, no taskbar button
        overlay.configure(bg=PANEL, highlightbackground=GREEN, highlightthickness=2)
        overlay.columnconfigure(0, weight=1)
        small = tk.Label(overlay, text="", font=self._fonts["overlay_small"], fg=TEXT, bg=PANEL, anchor="w")
        small.grid(row=0, column=0, sticky="ew", padx=12, pady=(8, 0))
        countdown = tk.Label(overlay, text="", font=self._fonts["overlay_time"], fg=GREEN, bg=PANEL, anchor="w")
        countdown.grid(row=1, column=0, sticky="ew", padx=12, pady=(0, 4))
        toast = tk.Label(
            overlay, text="", font=self._fonts["overlay_toast"], fg=AMBER, bg=PANEL, anchor="w", wraplength=OVERLAY_W - 24, justify="left"
        )
        toast.grid(row=2, column=0, sticky="ew", padx=12, pady=(0, 6))
        self._overlay = overlay
        self._overlay_labels = {"small": small, "time": countdown, "toast": toast}
        try:
            overlay.attributes("-alpha", 0.0)
        except tk.TclError:  # X11 without a compositing manager: map and unmap the window instead
            self._alpha_supported = False
        overlay.attributes("-topmost", True)
        self._place_overlay()
        if not self._alpha_supported:
            overlay.withdraw()

    def _place_overlay(self) -> None:
        screen = self.platform.virtual_screen()
        width = screen[2] if screen else self._root.winfo_screenwidth()
        height = screen[3] if screen else self._root.winfo_screenheight()
        self._overlay.geometry(f"{OVERLAY_W}x{OVERLAY_H}+{max(0, width - OVERLAY_W - 18)}+{max(0, height - OVERLAY_H - 76)}")

    def _register_handles(self) -> None:
        self._lock_hwnd = self.platform.window_handle(self._root)
        self.platform.register_own_window(self._lock_hwnd)
        if self._overlay is not None:
            self._overlay.update_idletasks()
            self._overlay_hwnd = self.platform.window_handle(self._overlay)
            self.platform.register_own_window(self._overlay_hwnd)
            self.platform.make_click_through(self._overlay_hwnd)  # never steal mouse or focus from the game

    # --- thread-safe API (any thread) -----------------------------------------
    def toast(self, text: str, seconds: int = TOAST_SECONDS) -> None:
        try:
            self._queue.put_nowait(("toast", (text, seconds)))
        except queue.Full:
            pass

    def quit(self) -> None:
        self._quit.set()

    def close(self) -> None:
        """Destroy the windows; also used when a later start-up step fails."""
        self._closing = True
        self._quit.set()
        for window in (self._overlay, self._root):
            if window is not None:
                try:
                    window.destroy()
                except Exception:  # already gone
                    pass
        self._root = None
        self._overlay = None

    # --- main loop (main thread) ---------------------------------------------
    def run(self) -> None:
        import signal

        try:
            signal.signal(signal.SIGINT, lambda *_args: self.quit())
            signal.signal(signal.SIGTERM, lambda *_args: self.quit())
        except (ValueError, OSError):  # not the main thread / not available on this platform
            pass
        root = self._root
        root.after(POLL_MS, self._poll)
        root.after(TICK_MS, self._tick)
        root.after(GUARD_MS, self._guard)
        try:
            root.mainloop()
        finally:
            self._closing = True
            try:
                root.destroy()
            except Exception:
                pass
            log.info("agent UI closed")

    def _poll(self) -> None:
        if self._closing or self._quit.is_set():
            self._root.quit()
            return
        while True:
            try:
                kind, (text, seconds) = self._queue.get_nowait()
            except queue.Empty:
                break
            if kind == "toast":
                self._toasts.append((text, time.monotonic() + seconds))
        self._sync_state()
        self._root.after(POLL_MS, self._poll)

    def _sync_state(self) -> None:
        state = self.state
        current = (state.locked, state.lock_reason, state.lock_message)
        if current == self._shown:
            return
        was_locked = self._shown[0] if self._shown else None
        self._shown = current
        if state.locked:
            if was_locked:
                self._update_lock_texts()  # only the reason changed while the window is already up
            else:
                self._show_lock()
        else:
            self._hide_lock()

    def _tick(self) -> None:
        if self._closing:
            return
        try:
            self._update_clock()
            self._update_lock_status()
            self._update_overlay()
        except Exception as exc:  # a destroyed widget must not kill the loop
            log.debug("tick failed: %s", exc)
        self._root.after(TICK_MS, self._tick)

    def _guard(self) -> None:
        if self._closing:
            return
        try:
            if self._shown and self._shown[0]:
                self._assert_lock_window()
        except Exception as exc:
            self._guard_errors += 1
            if self._guard_errors % 50 == 1:
                log.warning("could not re-assert the lock window (%s)", exc)
        self._root.after(GUARD_MS, self._guard)

    def _schedule_guard(self, delay_ms: int) -> None:
        if self._closing or not (self._shown and self._shown[0]):
            return
        try:
            self._root.after(delay_ms, self._assert_lock_window)
        except Exception:
            pass

    # --- lock window ---------------------------------------------------------
    def _show_lock(self) -> None:
        try:
            self._root.deiconify()
            self._root.attributes("-fullscreen", True)
            self._root.attributes("-topmost", True)
            self._update_lock_texts()
            self._assert_lock_window()
        except self._tk.TclError as exc:
            log.error("cannot show the lock screen: %s", exc)
        self._set_overlay(False)

    def _hide_lock(self) -> None:
        try:
            self._root.withdraw()
        except self._tk.TclError as exc:
            log.error("cannot hide the lock screen: %s", exc)
        self._set_overlay(self.state.session is not None)

    def _assert_lock_window(self) -> None:
        """Bring the lock screen back on top; called periodically and whenever it loses focus."""
        root = self._root
        if root is None or self._closing or not (self._shown and self._shown[0]):
            return
        if not root.attributes("-fullscreen"):  # lost after a resolution change or un-minimise
            root.attributes("-fullscreen", True)
        root.attributes("-topmost", True)
        if self.platform.is_foreground(self._lock_hwnd) is False:
            root.focus_force()
            self.platform.raise_foreground(self._lock_hwnd)
        root.lift()

    def _update_lock_texts(self) -> None:
        state = self.state
        headline, explanation = lock_text(state.lock_reason)
        self._labels["headline"].configure(text=headline)
        self._labels["explanation"].configure(text=explanation)
        self._labels["message"].configure(
            text=state.lock_message, fg=RED if state.lock_reason == "shutdown" else AMBER
        )
        self._labels["brand"].configure(text=(state.cafe_name or "WARNET").upper())
        self._labels["pc"].configure(text=f"PC  {state.pc_name}")
        self._labels["agent"].configure(text=f"Warnet Agent v{__version__}")
        self._last_status = None  # force the status line to refresh

    def _update_clock(self) -> None:
        self._labels["clock"].configure(text=time.strftime("%H:%M:%S    %a %d %b %Y"))

    def _update_lock_status(self) -> None:
        state = self.state
        cafe = (state.cafe_name or "WARNET").upper()
        current = (state.connected, state.last_error, cafe)
        if current == self._last_status:
            return
        self._last_status = current
        connected, error, cafe = current
        text, color = ("Server connected", GREEN) if connected else ("Cannot reach the server - retrying", RED)
        if error:
            text = f"{text}   |   {error}"
        self._labels["brand"].configure(text=cafe)
        self._labels["status"].configure(text=text, fg=color)

    # --- overlay -------------------------------------------------------------
    def _set_overlay(self, visible: bool) -> None:
        if self._overlay is None:
            return
        self._overlay_visible = visible
        try:
            if self._alpha_supported:
                self._overlay.attributes("-alpha", 0.92 if visible else 0.0)
            elif visible:
                self._overlay.deiconify()
            else:
                self._overlay.withdraw()
        except self._tk.TclError as exc:
            log.warning("overlay: %s", exc)

    def _update_overlay(self) -> None:
        if self._overlay is None:
            return
        now = time.monotonic()
        while self._toasts and self._toasts[0][1] <= now:
            self._toasts.popleft()
        if not self._overlay_visible:
            return
        session = self.state.session
        if session is None:
            self._overlay_labels["time"].configure(text="", fg=GREEN)
            self._overlay_labels["small"].configure(text=self.state.pc_name)
        else:
            remaining = session.remaining()
            suffix = (" (unconfirmed)" if session.restored else "") + ("" if self.state.connected else " (server offline)")
            self._overlay_labels["small"].configure(text=f"{self.state.pc_name}  |  {session.tier}{suffix}")
            color = GREEN if remaining > 300 else (AMBER if remaining > 60 else RED)
            self._overlay_labels["time"].configure(text=format_remaining(remaining), fg=color)
        self._overlay_labels["toast"].configure(text=self._toasts[0][0] if self._toasts else "")
