"""Real-time layer: one WebSocket link per connected PC agent plus the admin dashboards.

Every outbound message to an agent goes through an ``AgentLink`` outbox so a
single writer coroutine serialises sends on the socket. ``call()`` sends a
command and waits for the agent's acknowledgement (or the screenshot reply).
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from collections import deque
from typing import Any

from fastapi import WebSocket

log = logging.getLogger("warnet.realtime")


class LinkClosed(Exception):
    """The agent disconnected while a command was in flight."""


class NotConnected(Exception):
    """No agent is connected for this PC."""


class CommandFailed(Exception):
    """The agent did not answer a command within the timeout."""


def new_command_id() -> str:
    return uuid.uuid4().hex[:16]


class AgentLink:
    """Server side of one agent WebSocket."""

    def __init__(self, pc_id: int, websocket: WebSocket) -> None:
        self.pc_id = pc_id
        self.websocket = websocket
        self.connected_at = time.monotonic()
        self.last_rx = time.monotonic()
        self.closing = False
        self.outbox: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        self.pending: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._writer = asyncio.get_running_loop().create_task(self._writer_loop())

    async def _writer_loop(self) -> None:
        while True:
            message = await self.outbox.get()
            if message is None:
                return
            try:
                await self.websocket.send_text(json.dumps(message, separators=(",", ":")))
            except Exception:  # socket gone: the receive loop will clean up
                self.closing = True
                return

    @property
    def idle_seconds(self) -> float:
        """Seconds since the last frame arrived (the janitor closes links that stay silent)."""
        return time.monotonic() - self.last_rx

    def note_rx(self) -> None:
        self.last_rx = time.monotonic()

    def enqueue(self, message: dict[str, Any]) -> None:
        """Queue a fire-and-forget message (ignored when the link is closing)."""
        if not self.closing:
            self.outbox.put_nowait(message)

    async def call(self, message: dict[str, Any], timeout: float) -> dict[str, Any]:
        """Send a command and wait for the matching ``ack`` / ``screenshot`` reply."""
        command_id = message.setdefault("command_id", new_command_id())
        future: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        self.pending[command_id] = future
        try:
            self.enqueue(message)
            if self.closing:
                raise LinkClosed("agent link is closed")
            return await asyncio.wait_for(future, timeout)
        except asyncio.TimeoutError as exc:
            raise CommandFailed(f"no answer to command {message.get('type')!r}") from exc
        finally:
            self.pending.pop(command_id, None)

    def resolve(self, key: str | None, reply: dict[str, Any]) -> None:
        future = self.pending.get(key or "")
        if future is not None and not future.done():
            future.set_result(reply)

    def _fail_pending(self) -> None:
        for future in self.pending.values():
            if not future.done():
                future.set_exception(LinkClosed("agent disconnected"))
        self.pending.clear()

    def detach(self) -> None:
        """Stop the writer and fail every command still waiting for an answer."""
        self.closing = True
        self._fail_pending()
        self.outbox.put_nowait(None)

    async def close(self, code: int = 4000, reason: str = "closed by server") -> None:
        self.detach()
        self._writer.cancel()
        try:
            await self.websocket.close(code=code, reason=reason[:120])
        except Exception:  # already gone
            pass


class RealtimeManager:
    """Registry of agent links and connected admin dashboards (process-wide)."""

    def __init__(self) -> None:
        self.links: dict[int, AgentLink] = {}
        self.admins: set[WebSocket] = set()
        self._admin_lock = asyncio.Lock()
        self._events: dict[int, deque[str]] = {}  # pc_id -> ids of the last events handled

    def event_already_seen(self, pc_id: int, event_id: Any) -> bool:
        """Agents resend an event until it is acknowledged, so the same id can arrive twice
        (also over a new link after a reconnection)."""
        if not isinstance(event_id, str) or not event_id:
            return False
        seen = self._events.setdefault(pc_id, deque(maxlen=100))
        if event_id in seen:
            return True
        seen.append(event_id)
        return False

    # --- agents ------------------------------------------------------------
    def get(self, pc_id: int) -> AgentLink | None:
        link = self.links.get(pc_id)
        return None if link is None or link.closing else link

    def attach(self, pc_id: int, websocket: WebSocket) -> AgentLink:
        old = self.links.get(pc_id)
        link = AgentLink(pc_id, websocket)
        self.links[pc_id] = link
        if old is not None:
            # A second agent with the same identity showed up: the newest wins.
            log.warning("PC %s: replacing an existing agent connection", pc_id)
            old.detach()
            asyncio.get_running_loop().create_task(old.close(4001, "replaced by a new connection"))
        return link

    def detach(self, pc_id: int, link: AgentLink) -> bool:
        """Remove the link only if it is still the registered one. True when removed."""
        if self.links.get(pc_id) is not link:
            return False
        del self.links[pc_id]
        link.detach()
        link._writer.cancel()
        return True

    # --- admins ------------------------------------------------------------
    def add_admin(self, websocket: WebSocket) -> None:
        self.admins.add(websocket)

    def remove_admin(self, websocket: WebSocket) -> None:
        self.admins.discard(websocket)

    async def send_to_admin(self, websocket: WebSocket, message: dict[str, Any]) -> None:
        """Send to one dashboard (same lock as broadcast, so sends never interleave)."""
        data = json.dumps(message, separators=(",", ":"), default=str)
        async with self._admin_lock:
            try:
                await websocket.send_text(data)
            except Exception:
                self.admins.discard(websocket)

    async def send_to_admins(self, message: dict[str, Any]) -> None:
        """Broadcast a message to every connected dashboard (broken sockets are dropped)."""
        if not self.admins:
            return
        data = json.dumps(message, separators=(",", ":"), default=str)
        stale: list[WebSocket] = []
        async with self._admin_lock:
            for websocket in list(self.admins):
                try:
                    await websocket.send_text(data)
                except Exception:
                    stale.append(websocket)
        for websocket in stale:
            self.admins.discard(websocket)


manager = RealtimeManager()
