"""WebSocket client of the agent.

What it does
------------
- connects to the server (with its token, or the shared secret to enrol), reconnects
  with exponential backoff and sends a heartbeat every few seconds;
- applies what the server says: the ``sync`` sent after every connection is the
  truth, then the ``session_start`` / ``session_extend`` / ``session_end`` / ``lock``
  / ``shutdown`` commands, each acknowledged with the resulting state;
- runs the local countdown independently of the connection and locks the PC the
  moment the paid time is over, then tells the server with a ``session_expired`` event;
- answers the dashboard's screenshot and ping requests.

Losing the server never costs a paying customer their session (the local timer and
the lock screen keep working), and it never gives free time either: with no session
the PC stays locked, and the server confirms the state as soon as the link is back.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import random
import socket
import threading
import time
import urllib.parse
import uuid
from datetime import datetime, timezone
from typing import Any

import websockets

from . import __version__
from .config import AgentConfig
from .host.base import PlatformBase
from .identity import TokenStore
from .screenshot import ScreenCapturer, ScreenshotError
from .state import WARN_1_MINUTE_SECONDS, WARN_5_MINUTES_SECONDS, AgentState, parse_iso_utc
from .ui.base import UiProtocol

log = logging.getLogger("warnet.agent.client")

BACKOFF_INITIAL_SECONDS = 1.0
BACKOFF_MAX_SECONDS = 15.0  # every 8-23 s at the latest, so a server restart is noticed quickly
UNAUTHORIZED_BACKOFF_SECONDS = 60.0
STALE_LINK_GRACE_SECONDS = 10.0  # added to three heartbeat intervals before a silent link is dropped
WATCHDOG_INTERVAL_SECONDS = 0.5
PENDING_EVENTS_MAX = 20
RESEND_AFTER_SECONDS = 10.0  # an event the server has not acknowledged yet is sent again after this
WS_UNAUTHORIZED = 4401
MAX_INCOMING_BYTES = 1_000_000

START_TIME = time.monotonic()


def new_event_id() -> str:
    return uuid.uuid4().hex[:16]


def backoff_delay(attempt: int) -> float:
    """1, 2, 4 ... 30 s with +-50 % jitter, so a whole cafe does not reconnect in lockstep."""
    pure = min(BACKOFF_MAX_SECONDS, BACKOFF_INITIAL_SECONDS * 2 ** min(attempt, 6))
    return round(pure * random.uniform(0.5, 1.5), 2)


def iso_utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


class AgentClient:
    def __init__(
        self,
        config: AgentConfig,
        state: AgentState,
        ui: UiProtocol,
        host: PlatformBase,
        tokens: TokenStore,
        capturer: ScreenCapturer | None = None,
        kiosk: bool | None = None,
    ) -> None:
        self.config = config
        self.state = state
        self.ui = ui
        self.host = host
        self.tokens = tokens
        self.capturer = capturer or ScreenCapturer(config.screenshot_max_width, config.screenshot_quality)
        self.capturer.set_limits(min_interval_ms=config.screenshot_min_interval_ms)
        # kiosk = lock the PC for real (keyboard and mouse blocked).  Decided by the caller:
        # never in headless mode (tests, servers) and never without a lock screen to show.
        self.kiosk = bool(kiosk if kiosk is not None else (host.capabilities.input_block and not config.headless))
        self._loop = asyncio.new_event_loop()
        self._thread = threading.Thread(target=self._thread_main, name="warnet-client", daemon=True)
        self._stopping = threading.Event()
        self._lock_input_active = False
        # --- only touched on the loop thread ---
        self._ws: Any = None
        self._stop_event: asyncio.Event | None = None
        self._send_lock: asyncio.Lock | None = None
        self._auth_failed = False
        self._pending_events: list[dict[str, Any]] = []
        self._handlers = {
            "sync": self._on_sync,
            "enrolled": self._on_enrolled,
            "session_start": self._on_session_start,
            "session_extend": self._on_session_extend,
            "session_end": self._on_session_end,
            "lock": self._on_lock,
            "shutdown": self._on_shutdown,
            "screenshot_request": self._on_screenshot,
            "ping": self._on_ping,
            "heartbeat_ack": self._on_heartbeat_ack,
            "ack": self._on_ack,
            "error": self._on_error,
        }

    # --- public API (any thread) ----------------------------------------------
    @property
    def connected(self) -> bool:
        return self.state.connected

    def startup_policy(self, restored: bool) -> None:
        """Called once before the thread starts.  Fail closed: the PC is locked until the
        server confirms a session, unless the previous run left one that has not run out."""
        if self.config.disable_task_manager_when_locked:
            self.host.set_task_manager_enabled(True)  # a crashed run may have left it disabled
        if restored:
            self.state.set_locked(False, "", "")
            log.info("starting with the session saved by the previous run; the PC stays unlocked")
        else:
            self._lock("startup")

    def start(self) -> None:
        self._thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        """Stop the client and hand the keyboard and mouse back to the user."""
        self._stopping.set()
        if self._thread.is_alive():
            try:
                self._loop.call_soon_threadsafe(self._request_stop)
            except RuntimeError:  # loop already closed
                pass
            self._thread.join(timeout)
        self._release_kiosk()

    # --- locking (any thread; the platform calls are thread-safe) ---------------
    def _lock(self, reason: str, message: str = "") -> None:
        self.state.set_locked(True, reason, message)
        if self.kiosk:
            self._block_input()
        log.info("PC locked (%s)", reason)

    def _unlock(self) -> None:
        if self.kiosk:
            self._unblock_input()
        self.state.set_locked(False, "", "")
        log.info("PC unlocked")

    def _block_input(self) -> None:
        if self._lock_input_active:
            self.host.block_input()  # idempotent: makes sure the hook thread is alive
            return
        try:
            if self.host.block_input():
                self._lock_input_active = True
            else:
                log.error("keyboard and mouse could NOT be blocked: the lock screen is only cosmetic")
        except Exception:
            log.exception("block_input failed")
        if self.config.disable_task_manager_when_locked:
            self.host.set_task_manager_enabled(False)

    def _unblock_input(self) -> None:
        try:
            self.host.unblock_input()
        except Exception:
            log.exception("unblock_input failed")
        self._lock_input_active = False
        if self.config.disable_task_manager_when_locked:
            self.host.set_task_manager_enabled(True)

    def _release_kiosk(self) -> None:
        """On exit the PC must not stay locked."""
        self._unblock_input()

    # --- loop thread ----------------------------------------------------------
    def _thread_main(self) -> None:
        asyncio.set_event_loop(self._loop)
        try:
            self._loop.run_until_complete(self._main())
        except Exception:
            log.exception("client loop crashed")
        finally:
            self._loop.close()
            log.info("client stopped")

    def _request_stop(self) -> None:
        if self._stop_event is not None:
            self._stop_event.set()

    def _url(self) -> str:
        params = {
            "name": self.state.identity,
            "version": __version__[:32],
            "hostname": socket.gethostname()[:255],
        }
        token = self.tokens.load()
        if token:
            params["token"] = token
        elif self.config.secret:
            params["secret"] = self.config.secret
        return f"{self.config.ws_url}?{urllib.parse.urlencode(params)}"

    async def _main(self) -> None:
        stop_event = asyncio.Event()
        self._stop_event = stop_event
        self._send_lock = asyncio.Lock()
        watchdog = asyncio.create_task(self._watchdog())
        attempt = 0
        try:
            while not self._stopping.is_set():
                unauthorized = False
                try:
                    async with websockets.connect(
                        self._url(),
                        open_timeout=10,
                        close_timeout=5,
                        ping_interval=20,
                        ping_timeout=20,
                        compression=None,
                        max_size=MAX_INCOMING_BYTES,
                    ) as ws:
                        self._ws = ws
                        self.state.set_connection(True)
                        attempt = 0
                        log.info("connected to %s", self.config.ws_url)
                        await self._send(
                            {"type": "hello", "name": self.state.identity, "version": __version__[:32]}
                        )
                        await self._flush_pending_events()
                        receiver = asyncio.create_task(self._receive(ws))
                        sender = asyncio.create_task(self._heartbeat_loop(ws))
                        stop_wait = asyncio.create_task(stop_event.wait())
                        try:
                            await asyncio.wait({receiver, sender, stop_wait}, return_when=asyncio.FIRST_COMPLETED)
                        finally:
                            for task in (receiver, sender, stop_wait):
                                task.cancel()
                            await asyncio.gather(receiver, sender, stop_wait, return_exceptions=True)
                except asyncio.CancelledError:
                    break
                except websockets.exceptions.ConnectionClosed as exc:
                    code = exc.rcvd.code if exc.rcvd is not None else None
                    unauthorized = code == WS_UNAUTHORIZED
                except (websockets.exceptions.WebSocketException, OSError, TimeoutError) as exc:
                    log.warning("cannot reach the server: %s", exc)
                finally:
                    self._ws = None
                    self.state.set_connection(False)
                if self._auth_failed:  # the server answered "unauthorized" and then dropped the link
                    self._auth_failed = False
                    unauthorized = True
                if self._stopping.is_set():
                    break
                attempt += 1
                if unauthorized and self.tokens.load():
                    # The server no longer knows this PC's token (database reset or restored from a
                    # backup): enrol again with the shared secret instead of waiting a minute.
                    self.tokens.save(None)
                    log.warning("the server rejected this PC's token: enrolling again with the shared secret")
                    delay = backoff_delay(attempt)
                elif unauthorized:
                    self.state.last_error = "The server refused this PC: check its name and the enrollment secret"
                    delay = UNAUTHORIZED_BACKOFF_SECONDS
                    log.error(
                        "not authorized by the server: check this PC's name and the enrollment secret; "
                        "retrying in %.0f s",
                        delay,
                    )
                else:
                    delay = backoff_delay(attempt)
                try:
                    await asyncio.wait_for(stop_event.wait(), delay)
                except TimeoutError:
                    pass
        finally:
            watchdog.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await watchdog

    async def _flush_pending_events(self) -> None:
        """Send the queued events.  Each one stays queued until the server acknowledges it, so
        an event is never lost when the link dies while it is being sent."""
        now = time.monotonic()
        for pending in list(self._pending_events):
            if pending["sent_at"] is not None and now - pending["sent_at"] < RESEND_AFTER_SECONDS:
                continue
            try:
                await self._send(pending["message"])
            except Exception as exc:
                log.debug("queued event not sent yet: %s", exc)
                return
            pending["sent_at"] = time.monotonic()

    # --- sending -------------------------------------------------------------
    async def _send(self, message: dict[str, Any]) -> None:
        ws = self._ws
        if ws is None:
            raise ConnectionError("not connected")
        assert self._send_lock is not None
        async with self._send_lock:
            await ws.send(json.dumps(message, separators=(",", ":"), ensure_ascii=False))

    async def _emit_event(self, event: str, data: dict[str, Any]) -> None:
        """Tell the server something happened here (expiry, shutdown...).  The event is kept
        and resent after a reconnection until the server acknowledges it."""
        message = {"type": "event", "event": event, "command_id": new_event_id(), **data}
        self._pending_events.append({"message": message, "sent_at": None})
        del self._pending_events[:-PENDING_EVENTS_MAX]
        if self._ws is None:
            log.info("server unreachable, the %s event is queued until the link is back", event)
        await self._flush_pending_events()

    async def _on_ack(self, message: dict[str, Any]) -> None:
        """The server took over a queued event: it can be dropped."""
        command_id = message.get("command_id")
        for pending in self._pending_events:
            if pending["message"].get("command_id") == command_id:
                self._pending_events.remove(pending)
                log.info("the %s event reached the server", pending["message"].get("event"))
                return

    async def _ack(self, message: dict[str, Any], ok: bool = True, error: str | None = None) -> None:
        reply: dict[str, Any] = {
            "type": "ack",
            "command_id": message.get("command_id"),
            "ok": ok,
            "state": self.state.summary(),
        }
        if error:
            reply["error"] = error
        await self._send(reply)

    async def _heartbeat_loop(self, ws) -> None:
        while True:
            try:
                await self._send(self._heartbeat())
            except Exception as exc:
                log.warning("heartbeat could not be sent: %s", exc)
                return
            await asyncio.sleep(self.state.heartbeat_interval)

    def _heartbeat(self) -> dict[str, Any]:
        window, app = self._activity()
        summary = self.state.summary()
        remaining = summary["remaining_seconds"]
        return {
            "type": "heartbeat",
            "name": self.state.identity,
            "version": __version__[:32],
            "session_id": summary["session_id"],
            "locked": summary["locked"],
            "remaining_seconds": None if remaining is None else round(remaining, 1),
            "active_window": window,
            "active_app": app,
            "lock_reason": summary["lock_reason"],
            "uptime_seconds": int(time.monotonic() - START_TIME),
        }

    def _activity(self) -> tuple[str | None, str | None]:
        if self.state.locked:
            self.state.set_activity(None, None)
            return None, None
        try:
            window, app = self.host.active_window()
        except Exception as exc:  # a lookup must never break the heartbeat
            log.debug("active window lookup failed: %s", exc)
            window, app = None, None
        self.state.set_activity(window, app)
        return window, app

    # --- receiving -----------------------------------------------------------
    async def _receive(self, ws) -> None:
        async for raw in ws:
            self.state.note_rx()
            try:
                message = json.loads(raw)
            except ValueError:
                log.warning("message from the server is not JSON: %.80r", raw)
                continue
            if not isinstance(message, dict):
                continue
            handler = self._handlers.get(message.get("type"))
            if handler is None:
                log.debug("unsupported message from the server: %s", message.get("type"))
                continue
            try:
                await handler(message)
            except (websockets.exceptions.WebSocketException, ConnectionError):
                raise  # the link is gone: reconnect
            except Exception:
                log.exception("handling %r failed", message.get("type"))
            if self._auth_failed:
                await ws.close(code=1000, reason="unauthorized")
                return

    @staticmethod
    def _remaining_seconds(session: dict[str, Any], server_time: Any) -> float:
        """Paid time left according to the server.  With ``server_time`` the result does not
        depend on this PC's clock at all (both timestamps come from the server)."""
        expires = parse_iso_utc(session.get("expires_at"))
        now = parse_iso_utc(server_time)
        if expires is not None and now is not None:
            return max(0.0, (expires - now).total_seconds())
        value = session.get("remaining_seconds")
        return max(0.0, float(value)) if isinstance(value, (int, float)) else 0.0

    def _apply_session(
        self, payload: dict[str, Any], remaining: float, source: str, *, extension: bool = False
    ) -> bool:
        """Start or re-anchor the session; True when it is a new one."""
        session_id = int(payload.get("id") or 0)
        current = self.state.session
        if current is not None and current.id == session_id:
            self.state.reanchor(session_id, remaining)
            self.state.confirm_restored()
            if extension:
                self._rewind_warnings(remaining)
            return False
        self.state.apply_session(payload, remaining)
        log.info(
            "session %s applied (%s, %d min, %.0f s left) from %s",
            session_id,
            payload.get("tier"),
            int(payload.get("total_minutes") or 0),
            remaining,
            source,
        )
        return True

    def _rewind_warnings(self, remaining: float) -> None:
        """After "add time" the thresholds that were left behind may fire once more."""
        session = self.state.session
        if session is None:
            return
        if remaining > WARN_5_MINUTES_SECONDS:
            session.warned_5_minutes = False
        if remaining > WARN_1_MINUTE_SECONDS:
            session.warned_1_minute = False

    async def _on_sync(self, message: dict[str, Any]) -> None:
        """The server's view of this PC, sent after every connection and whenever a heartbeat disagreed."""
        self.state.set_identity(
            message.get("pc_name"), message.get("cafe_name"), message.get("heartbeat_interval_seconds")
        )
        self.state.last_error = None
        session = message.get("session")
        active = isinstance(session, dict) and session.get("id") and session.get("status", "active") == "active"
        if not active:
            current = self.state.session
            if current is not None:
                log.info("session %s is over on the server (%s): locking", current.id, message.get("reason"))
                self.state.clear_session()
            self._lock("no_session")
            return
        remaining = self._remaining_seconds(session, message.get("server_time"))
        self._apply_session(session, remaining, f"sync ({message.get('reason', 'connected')})")
        self._unlock()

    async def _on_enrolled(self, message: dict[str, Any]) -> None:
        token = message.get("token")
        if isinstance(token, str) and token:
            self.tokens.save(token)
            log.info("enrolled by the server; the per-PC token is saved")
        self.state.set_identity(None, None, message.get("heartbeat_interval_seconds"))

    async def _on_session_start(self, message: dict[str, Any]) -> None:
        session = message.get("session")
        if not isinstance(session, dict) or not session.get("id"):
            await self._ack(message, ok=False, error="missing session")
            return
        self._apply_session(session, self._remaining_seconds(session, None), "session_start")
        self._unlock()
        self.ui.toast(f"Session started: {int(session.get('total_minutes') or 0)} minute(s). Enjoy your game!")
        await self._ack(message)

    async def _on_session_extend(self, message: dict[str, Any]) -> None:
        session = message.get("session")
        if not isinstance(session, dict) or not session.get("id"):
            await self._ack(message, ok=False, error="missing session")
            return
        added = int(message.get("added_minutes") or 0)
        remaining = self._remaining_seconds(session, None)
        self._apply_session(session, remaining, "session_extend", extension=True)
        self._unlock()
        self.ui.toast(f"{added} minute(s) added. Thank you!" if added else "Time extended.")
        await self._ack(message)

    async def _on_session_end(self, message: dict[str, Any]) -> None:
        # reason: admin_end (closed from the dashboard), expired (the server's clock says the time is up), shutdown
        self.state.clear_session()
        self._lock("expired" if message.get("reason") == "expired" else "ended")
        await self._ack(message)

    async def _on_lock(self, message: dict[str, Any]) -> None:
        self.state.clear_session()
        self._lock("admin")
        await self._ack(message)

    async def _on_shutdown(self, message: dict[str, Any]) -> None:
        delay = max(0, int(message.get("delay_seconds") or 0))
        restart = bool(message.get("restart"))
        text = str(message.get("message") or "")[:200]
        if not self.host.capabilities.shutdown:
            # Refuse before anything changes: the server keeps the session running and
            # shows the reason to the admin.
            log.info("shutdown request refused: not supported on this platform")
            await self._ack(message, ok=False, error="this agent cannot shut the PC down (unsupported platform)")
            return
        await self._ack(message)  # answer first: the PC may go down right after
        action = "restart" if restart else "shut down"
        when = "now" if delay <= 0 else f"in {delay} s"
        self._lock("shutdown", f"Windows will {action} this PC {when}" + (f": {text}" if text else ""))
        try:
            await asyncio.get_running_loop().run_in_executor(None, self.host.shutdown, delay, restart, text)
            await self._emit_event("shutdown_scheduled", {"delay_seconds": delay, "restart": restart})
        except Exception as exc:  # PlatformError from the host, or a missing shutdown.exe
            log.error("shutdown refused: %s", exc)
            # The server already ended the session, so the PC shows the normal "ask the cashier" lock.
            self._lock("ended", f"Windows did not accept the {action} command: {exc}")
            await self._emit_event("shutdown_failed", {"error": str(exc)})

    async def _on_ping(self, message: dict[str, Any]) -> None:
        await self._send({"type": "pong", "command_id": message.get("command_id"), "state": self.state.summary()})

    async def _on_screenshot(self, message: dict[str, Any]) -> None:
        reply = {
            "type": "screenshot",
            "command_id": message.get("command_id"),
            "request_id": message.get("request_id"),
            "captured_at": iso_utc_now(),
        }
        window, app = self._activity()
        try:
            frame = await asyncio.get_running_loop().run_in_executor(
                None, self.capturer.capture_base64, message.get("max_width"), message.get("quality")
            )
        except ScreenshotError as exc:
            log.warning("screenshot request failed: %s", exc)
            await self._send({**reply, "ok": False, "error": str(exc), "image_base64": ""})
            return
        await self._send(
            {**reply, "ok": True, "active_window": window, "active_app": app, **frame}
        )

    async def _on_heartbeat_ack(self, message: dict[str, Any]) -> None:
        self.state.set_identity(message.get("pc_name"), None, None)
        session = message.get("session")
        if isinstance(session, dict) and session.get("id"):
            value = session.get("remaining_seconds")
            if isinstance(value, (int, float)):
                self.state.reanchor(int(session["id"]), float(value))
        if self._pending_events:  # the answer proves the link works in both directions
            await self._flush_pending_events()

    async def _on_error(self, message: dict[str, Any]) -> None:
        code = str(message.get("code") or "error")
        if code == "unauthorized":
            self._auth_failed = True
            log.error("server: %s", message.get("message"))
        else:
            log.warning("server reports %s: %s", code, message.get("message"))

    # --- watchdog: the local countdown ---------------------------------------
    async def _watchdog(self) -> None:
        while True:
            await asyncio.sleep(WATCHDOG_INTERVAL_SECONDS)
            try:
                await self._check_expiry()
                self._check_warnings()
                await self._check_stale_link()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("watchdog tick failed")

    async def _check_expiry(self) -> None:
        """Auto-terminate: the paid time is over -> lock at once, then tell the server."""
        if not self.state.is_expired():
            return
        session = self.state.mark_expired()
        if session is None:
            return
        log.warning("time is up for session %s on %s: locking", session.id, self.state.pc_name)
        self.state.clear_session()
        self._lock("expired")
        await self._emit_event(
            "session_expired", {"session_id": session.id, "tier": session.tier, "pc_name": self.state.pc_name}
        )

    def _check_warnings(self) -> None:
        session = self.state.session
        if session is None or self.state.locked:
            return
        remaining = session.remaining()
        if remaining <= WARN_1_MINUTE_SECONDS:
            if not session.warned_1_minute:
                session.warned_1_minute = True
                session.warned_5_minutes = True  # obsolete once the last minute is running
                self.ui.toast("Last minute! Please save your game.")
        elif remaining <= WARN_5_MINUTES_SECONDS and not session.warned_5_minutes:
            session.warned_5_minutes = True
            self.ui.toast("5 minutes remaining")

    async def _check_stale_link(self) -> None:
        """A silent link is treated as lost: the socket is closed and reopened."""
        ws = self._ws
        if ws is None or not self.state.connected:
            return
        silent = self.state.seconds_since_rx()
        if silent > self.state.heartbeat_interval * 3 + STALE_LINK_GRACE_SECONDS:
            log.warning("no answer from the server for %.0f s: reconnecting", silent)
            await ws.close(code=4000, reason="heartbeat timeout")
