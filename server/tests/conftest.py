"""Shared test setup: isolated temp data dir, fixed secrets, a threaded fake agent.

The fake agent speaks the real /api/ws/agent protocol over a real WebSocket, so
the server-side WebSocket, command/ack and sync logic are exercised end-to-end.
"""
from __future__ import annotations

import base64
import io
import os
import sys
import tempfile
import threading
import time
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVER_DIR))

# must happen before any `app` import
os.environ["WARNET_DATA_DIR"] = tempfile.mkdtemp(prefix="warnet-test-")
os.environ["WARNET_ADMIN_USERNAME"] = "admin"
os.environ["WARNET_ADMIN_PASSWORD"] = "test-password"
os.environ["WARNET_AGENT_ENROLL_SECRET"] = "test-secret"
os.environ["WARNET_LOG_LEVEL"] = "WARNING"
os.environ["WARNET_OFFLINE_AFTER_SECONDS"] = "6"
os.environ["WARNET_STALE_LINK_SECONDS"] = "60"
os.environ["WARNET_COMMAND_TIMEOUT_SECONDS"] = "1.5"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

ADMIN_PASSWORD = "test-password"
ENROLL_SECRET = "test-secret"


def _tiny_jpeg() -> bytes:
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGB", (64, 36), (30, 120, 200)).save(buffer, format="JPEG", quality=60)
    return buffer.getvalue()


TINY_JPEG = _tiny_jpeg()


class FakeAgent(threading.Thread):
    """Minimal agent: connects over WebSocket, applies sync/commands, answers acks."""

    def __init__(
        self,
        client: TestClient,
        name: str,
        secret: str | None = ENROLL_SECRET,
        token: str | None = None,
        ack: bool = True,
    ) -> None:
        super().__init__(daemon=True)
        self.client, self.name, self.secret, self.token, self.ack = client, name, secret, token, ack
        self.messages: list[dict] = []
        self.lock = threading.Lock()
        self.ws = None
        self.error: Exception | None = None
        self.locked = True
        self.session: dict | None = None
        self.remaining_override: float | None = None
        self.extra_query = ""

    @property
    def url(self) -> str:
        params = [f"name={self.name}", "version=test"]
        if self.token:
            params.append(f"token={self.token}")
        if self.secret:
            params.append(f"secret={self.secret}")
        return "/api/ws/agent?" + "&".join(params) + self.extra_query

    def run(self) -> None:
        try:
            with self.client.websocket_connect(self.url) as ws:
                self.ws = ws
                ws.send_json({"type": "hello", "name": self.name, "version": "test"})
                while True:
                    message = ws.receive_json()
                    self.messages.append(message)
                    self.handle(message)
        except Exception as exc:  # normal on close
            self.error = exc

    def send(self, message: dict) -> None:
        with self.lock:
            if self.ws is not None:
                self.ws.send_json(message)

    def heartbeat(self, **overrides) -> None:
        remaining = None if self.session is None else max(0.0, self.session["remaining_seconds"])
        if self.remaining_override is not None:
            remaining = self.remaining_override
        payload = {
            "type": "heartbeat",
            "name": self.name,
            "session_id": self.session["id"] if self.session else None,
            "locked": self.locked,
            "remaining_seconds": remaining,
            "active_window": "Google Chrome - YouTube",
            "active_app": "chrome.exe",
        }
        payload.update(overrides)
        self.send(payload)

    def handle(self, message: dict) -> None:
        kind = message.get("type")
        if kind == "sync":
            self.apply_session(message.get("session"))
            self.heartbeat()
        elif kind == "session_start":
            self.apply_session(message["session"])
            self.acknowledge(message)
        elif kind == "session_extend":
            self.apply_session(message["session"])
            self.acknowledge(message)
        elif kind in ("session_end", "lock"):
            self.locked, self.session = True, None
            self.acknowledge(message)
        elif kind == "screenshot_request":
            self.send(
                {
                    "type": "screenshot",
                    "command_id": message.get("command_id"),
                    "request_id": message.get("request_id"),
                    "image_base64": base64.b64encode(TINY_JPEG).decode(),
                    "active_window": "Google Chrome - YouTube",
                }
            )
        elif kind == "ping":
            self.send({"type": "pong", "command_id": message.get("command_id")})
        elif kind == "shutdown":
            self.acknowledge(message)

    def acknowledge(self, message: dict) -> None:
        if self.ack:
            self.send({"type": "ack", "command_id": message.get("command_id"), "ok": True,
                       "state": {"locked": self.locked, "session_id": self.session["id"] if self.session else None}})

    def apply_session(self, session: dict | None) -> None:
        self.session = session
        self.locked = session is None

    def wait_for(self, kind: str, timeout: float = 5.0) -> dict | None:
        deadline = time.time() + timeout
        while time.time() < deadline:
            for message in list(self.messages):
                if message.get("type") == kind:
                    return message
            time.sleep(0.02)
        return None

    def count(self, kind: str) -> int:
        return sum(1 for m in self.messages if m.get("type") == kind)

    def close(self) -> None:
        with self.lock:
            if self.ws is not None:
                try:
                    self.ws.close(1000)
                except Exception:
                    pass


@pytest.fixture(autouse=True)
def _reset_login_throttle():
    """The login throttle is per-IP and in-memory: start every test with a clean slate."""
    from app.routers import auth as auth_router

    auth_router._failures.clear()
    yield
    auth_router._failures.clear()


class CloseEcho:
    """Test-only ASGI wrapper that completes the close handshake after a client disconnect.

    Starlette's TestClient never releases a thread that is blocked in ``receive_json()``
    once the application has consumed the ``websocket.disconnect`` event, which would
    deadlock the client teardown whenever an agent thread is still reading.  A real
    server completes the handshake, so after the app has finished handling the
    disconnect the wrapper sends the close frame the blocked thread is waiting for.
    """

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "websocket":
            await self.app(scope, receive, send)
            return
        state = {"disconnected": False, "closed": False}

        async def send_wrapper(message: dict) -> None:
            if message["type"] == "websocket.close":
                state["closed"] = True
            await send(message)

        async def receive_wrapper() -> dict:
            message = await receive()
            if message["type"] == "websocket.disconnect":
                state["disconnected"] = True
            return message

        try:
            await self.app(scope, receive_wrapper, send_wrapper)
        finally:
            if state["disconnected"] and not state["closed"]:
                try:
                    await send({"type": "websocket.close", "code": 1000, "reason": "disconnected"})
                except Exception:  # client already gone
                    pass


async def _reset_database() -> None:
    """Empty the business tables: every test starts from a freshly seeded database."""
    from sqlalchemy import delete, text

    from app.database import SessionLocal
    from app.models import (
        DEFAULT_TIERS, PC, PCEvent, Expense, PosSale, PosSaleItem, Pricing, Product, Session, Shift, TVPairing, Transaction,
    )

    async with SessionLocal() as db:
        # pcs.current_session_id points back at sessions, so clear it before deleting sessions
        await db.execute(text("UPDATE pcs SET current_session_id = NULL"))
        for table in (Transaction, PCEvent, PosSaleItem, PosSale, Expense, Shift, Session, PC, Pricing, TVPairing, Product):
            await db.execute(delete(table))
        for order, (name, price) in enumerate(DEFAULT_TIERS):
            db.add(Pricing(tier_name=name, price_per_hour=price, sort_order=order))
        await db.commit()


@pytest.fixture()
def client():
    from app.main import app

    with TestClient(CloseEcho(app)) as test_client:
        test_client.portal.call(_reset_database)
        yield test_client


@pytest.fixture()
def headers(client):
    response = client.post("/api/auth/login", json={"username": "admin", "password": ADMIN_PASSWORD})
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


@pytest.fixture()
def agent(client):
    fake = FakeAgent(client, "PC-01")
    fake.start()
    assert fake.wait_for("sync", 5) is not None, "agent did not receive the initial sync"
    yield fake
    fake.close()


def wait_until(predicate, timeout: float = 8.0, step: float = 0.05):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(step)
    return predicate()
