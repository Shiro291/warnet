"""Agent WebSocket: /ws/agent?name=PC-01&token=... (or secret=... to enroll).

Message flow
------------
agent -> server : hello, heartbeat, ack, screenshot, event, pong
server -> agent : enrolled, sync, session_start, session_extend, session_end,
                  lock, screenshot_request, shutdown, ping, heartbeat_ack, ack

The server is the source of truth: on every connection, and whenever a heartbeat
disagrees with the database, it sends ``sync`` carrying the session the agent
must apply (or ``null`` to lock).  An ``event`` from the agent is acknowledged
only after it has been handled; the agent resends it otherwise.
"""
from __future__ import annotations

import json
import logging
import secrets
from typing import Any

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
from sqlalchemy import select

from ..config import settings
from ..database import SessionLocal
from ..models import PC, DEVICE_TYPE_PC, STATUS_OFFLINE, utcnow
from ..realtime import manager
from ..serializers import iso, pc_to_dict, session_to_dict
from ..services import pcs as pc_service
from ..services import sessions as session_service

router = APIRouter()
log = logging.getLogger("warnet.ws_agent")

WS_UNAUTHORIZED = 4401


class AgentAuthError(Exception):
    pass


async def authenticate_agent(db, identity: str, token: str | None, secret: str | None) -> tuple[PC, str | None]:
    """Return (pc, new_token_or_None).

    - valid per-PC token -> normal reconnect
    - valid shared secret -> enroll (create the PC if unknown) and issue a new token
    """
    identity = identity.strip()
    pc = (await db.scalars(select(PC).where(PC.identity == identity))).first()
    if pc is not None and pc.token and token and secrets.compare_digest(pc.token, token):
        return pc, None
    if secret and settings.agent_enroll_secret and secrets.compare_digest(settings.agent_enroll_secret, secret):
        token = secrets.token_hex(24)
        if pc is None:
            pc = PC(identity=identity, name=identity, device_type=DEVICE_TYPE_PC, token=token, status=STATUS_OFFLINE, first_seen_at=utcnow())
        else:
            pc.token = token
            pc.device_type = DEVICE_TYPE_PC  # an enrolling unit runs the agent
        db.add(pc)
        await db.commit()
        return pc, token
    raise AgentAuthError("Unknown PC name or wrong token/secret")


async def send_sync(link, pc_id: int, reason: str) -> None:
    """Tell the agent which session it must apply right now (null = lock)."""
    async with SessionLocal() as db:
        pc = await pc_service.load_pc(db, pc_id)
        session = pc_service.effective_session(pc)
        link.enqueue(
            {
                "type": "sync",
                "reason": reason,
                "server_time": iso(utcnow()),
                "heartbeat_interval_seconds": settings.heartbeat_interval_seconds,
                "pc_name": pc.name,
                "cafe_name": settings.cafe_name,
                "session": session_to_dict(session) if session is not None else None,
            }
        )


def _needs_sync(session, message: dict[str, Any], now) -> bool:
    agent_session = message.get("session_id")
    locked = message.get("locked")
    if session is None:
        return agent_session is not None or locked is False
    if agent_session != session.id or locked is True:
        return True
    remaining = message.get("remaining_seconds")
    if isinstance(remaining, (int, float)) and abs(remaining - pc_service.remaining_seconds(session.expires_at, now)) > 30:
        return True
    return False


async def on_heartbeat(link, message: dict[str, Any]) -> None:
    now = utcnow()
    async with SessionLocal() as db:
        pc = await pc_service.load_pc(db, link.pc_id)
        pc.last_seen_at = now
        pc_service.apply_agent_state(pc, message, now)
        session = pc_service.effective_session(pc, now)
        await db.commit()

        snapshot = pc_to_dict(pc, now)
        ack = {
            "type": "heartbeat_ack",
            "server_time": iso(now),
            "pc_name": pc.name,
            "session": snapshot["session"],
        }
        out_of_step = session is not None and _needs_sync(session, message, now)

    link.enqueue(ack)
    if out_of_step:  # e.g. "add time" while the agent was unreachable: deliver the new expiry
        await send_sync(link, link.pc_id, reason="heartbeat_mismatch")
    await manager.send_to_admins({"type": "pc", "pc": snapshot})


async def on_agent_event(link, message: dict[str, Any]) -> None:
    """Notifications such as ``session_expired`` (timer hit zero on the PC).

    The agent resends an event until it gets the acknowledgement sent by ``handle_message``,
    so the same event id can arrive twice (link dropped after the first copy)."""
    event = str(message.get("event") or "unknown")
    if manager.event_already_seen(link.pc_id, message.get("command_id")):
        log.info("PC %s: %s event %s already handled", link.pc_id, event, message.get("command_id"))
        return
    now = utcnow()
    ended = None
    pc = None
    async with SessionLocal() as db:
        try:
            pc = await pc_service.load_pc(db, link.pc_id)
        except Exception:
            return
        session = pc_service.effective_session(pc, now)
        if event in ("session_expired", "locked"):
            pc.agent_locked = True
        elif event == "unlocked":
            pc.agent_locked = False
        if event == "session_expired" and session is not None and message.get("session_id") in (None, session.id):
            session_service._finish(session, pc, now, "expired", ended_at=session.expires_at)
            ended = session
        pc.status = pc_service.derive_status(pc, now)
        await db.commit()

    await pc_service.record_event(
        link.pc_id, f"agent_{event}", {k: v for k, v in message.items() if k not in ("type", "event")}
    )
    if ended is not None:
        await manager.send_to_admins(
            {"type": "session", "event": "ended", "reason": "expired", "session": session_to_dict(ended, now)}
        )
    if pc is not None:
        await pc_service.broadcast_pc(pc, now)


async def handle_message(link, message: dict[str, Any]) -> None:
    kind = message.get("type")
    if kind == "hello":
        pass  # the state sync is sent on connection, before this hello is read
    elif kind == "heartbeat":
        await on_heartbeat(link, message)
    elif kind == "event":
        await on_agent_event(link, message)
        link.enqueue({"type": "ack", "command_id": message.get("command_id"), "ok": True, "event": message.get("event")})
    elif kind in ("ack", "screenshot", "pong"):
        link.resolve(message.get("command_id") or message.get("request_id"), message)
    else:
        link.enqueue({"type": "error", "code": "unknown_message", "message": f"Unsupported message type: {kind}"})


@router.websocket("/ws/agent")
async def agent_ws(
    websocket: WebSocket,
    name: str = Query(min_length=1, max_length=64),
    token: str | None = Query(default=None, max_length=128),
    secret: str | None = Query(default=None, max_length=256),
    version: str = Query(default="unknown", max_length=32),
    hostname: str | None = Query(default=None, max_length=255),
) -> None:
    await websocket.accept()
    client_ip = websocket.client.host if websocket.client else None

    try:
        async with SessionLocal() as db:
            pc, issued_token = await authenticate_agent(db, name, token, secret)
            now = utcnow()
            pc.last_seen_at = now
            pc.agent_version = version
            pc.ip_address = client_ip
            if hostname:
                pc.hostname = hostname[:255]
            await db.commit()
    except AgentAuthError as exc:
        await websocket.send_text(json.dumps({"type": "error", "code": "unauthorized", "message": str(exc)}))
        await websocket.close(code=WS_UNAUTHORIZED, reason="unauthorized")
        return

    pc_id, pc_name = pc.id, pc.name
    link = manager.attach(pc_id, websocket)
    if issued_token:
        link.enqueue({"type": "enrolled", "token": issued_token, "heartbeat_interval_seconds": settings.heartbeat_interval_seconds})
    await pc_service.record_event(pc_id, "agent_connected", {"version": version, "ip": client_ip})
    log.info("PC %s (%s) connected from %s (%s)", pc_name, name, client_ip, version)

    try:
        await send_sync(link, pc_id, reason="connected")
        while True:
            raw = await websocket.receive_text()
            try:
                message = json.loads(raw)
            except ValueError:
                link.enqueue({"type": "error", "code": "bad_json", "message": "Message is not valid JSON"})
                continue
            if not isinstance(message, dict):
                continue
            link.note_rx()  # heartbeats keep the link alive; silence gets it closed by the janitor
            await handle_message(link, message)
    except WebSocketDisconnect as exc:
        log.info("PC %s disconnected (code %s)", pc_name, exc.code)
        await pc_service.record_event(pc_id, "agent_disconnected", {"code": exc.code})
    except Exception as exc:  # e.g. the server closed/replaced the socket
        log.info("PC %s connection ended: %s", pc_name, exc)
        await pc_service.record_event(pc_id, "agent_disconnected", {"error": str(exc)[:200]})
    finally:
        manager.detach(pc_id, link)
