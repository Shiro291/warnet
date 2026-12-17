"""Admin WebSocket: /ws/admin?token=<jwt>

Pushes the live PC grid to the dashboards: a full snapshot on connect, then
one ``pc`` message per change plus session / transaction / pricing events.
"""
from __future__ import annotations

import json
import logging

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect

from ..database import SessionLocal
from ..formatting import display_settings
from ..models import utcnow
from ..realtime import manager
from ..serializers import iso, pc_to_dict, pricing_to_dict, user_to_dict
from ..services import pcs as pc_service
from ..services import pricing, reports
from .auth import get_ws_user

router = APIRouter()
log = logging.getLogger("warnet.ws_admin")


def _dumps(message: dict) -> str:
    return json.dumps(message, separators=(",", ":"), default=str)


@router.websocket("/ws/admin")
async def admin_ws(websocket: WebSocket, token: str = Query(default="")) -> None:
    user = await get_ws_user(token) if token else None
    if user is None:
        await websocket.accept()
        await websocket.send_text(_dumps({"type": "error", "code": "unauthorized", "message": "Sign in again."}))
        await websocket.close(code=4401, reason="unauthorized")
        return

    await websocket.accept()
    try:
        async with SessionLocal() as db:
            now = utcnow()
            pcs = await pc_service.list_pcs(db)
            tiers = await pricing.list_tiers(db)
            today = await reports.today_summary(db)
        await websocket.send_text(
            _dumps(
                {
                    "type": "hello",
                    "server_time": iso(now),
                    "meta": {**display_settings(), "user": user_to_dict(user)},
                    "tiers": [pricing_to_dict(t) for t in tiers],
                    "today": today,
                }
            )
        )
        await websocket.send_text(_dumps({"type": "pcs", "pcs": [pc_to_dict(p, now) for p in pcs]}))
        manager.add_admin(websocket)  # only now, so no broadcast can interleave with the lines above
        while True:
            raw = await websocket.receive_text()
            try:
                message = json.loads(raw)
            except ValueError:
                continue
            if message.get("type") == "ping":  # keep-alive from the dashboard
                await manager.send_to_admin(websocket, {"type": "pong", "server_time": iso(utcnow())})
    except WebSocketDisconnect:
        pass
    except Exception:
        log.debug("Admin WebSocket closed with an error", exc_info=True)
    finally:
        manager.remove_admin(websocket)
