"""PC endpoints: list, edit, remote actions (lock, shutdown, ping, screenshot, start session)."""
from __future__ import annotations

import base64
import binascii
import logging
import secrets
import time

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..database import get_db
from ..deps import get_current_user
from ..errors import AppError
from ..formatting import display_settings
from ..models import PC, Transaction, User, utcnow
from ..models import DEVICE_TYPE_PC, STATUS_OFFLINE
from ..schemas import PCCreateRequest, PCUpdateRequest, PlugActionRequest, SessionStartRequest, ShutdownRequest
from ..serializers import iso, pc_to_dict, pricing_to_dict
from ..services import pcs as pc_service
from ..services import plugs as plug_service
from ..services import pricing, reports
from ..services import sessions as session_service

router = APIRouter(prefix="/pcs", tags=["pcs"])
log = logging.getLogger("warnet.pcs")


@router.get("")
async def list_pcs(
    include_hidden: bool = False,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Everything the dashboard grid needs in one call (also used when the WebSocket is down)."""
    now = utcnow()
    pcs = await pc_service.list_pcs(db, include_hidden=include_hidden)
    tiers = await pricing.list_tiers(db)
    return {
        "pcs": [pc_to_dict(pc, now) for pc in pcs],
        "tiers": [pricing_to_dict(t) for t in tiers],
        "today": await reports.today_summary(db),
        "server_time": iso(now),
        "meta": display_settings(),
    }


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_pc(
    payload: PCCreateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Create a PlayStation/TV seat by hand (Setup tab). No agent ever connects to these —
    the cashier sells time on them and the dashboard alarms when the time is up."""
    name = payload.name.strip()
    if not name:
        raise AppError(422, "invalid_name", "Unit name cannot be empty.")
    duplicate = (
        await db.scalars(select(PC).where(func.lower(PC.name) == name.lower()).limit(1))
    ).first()
    if duplicate:
        raise AppError(409, "name_taken", f"Another unit already uses the name '{name}'.")
    if payload.default_tier_id is not None:
        await pricing.get_tier(db, payload.default_tier_id)
    try:
        plug_url = plug_service.normalize_plug_url(payload.plug_url)
    except ValueError as exc:
        raise AppError(422, "invalid_plug_url", str(exc))
    pc = PC(
        identity=f"{payload.device_type}-{name.lower().replace(' ', '-')}-{secrets.token_hex(3)}",
        name=name,
        device_type=payload.device_type,
        status=STATUS_OFFLINE,
        default_tier_id=payload.default_tier_id,
        plug_url=plug_url,
        first_seen_at=utcnow(),
    )
    pc.status = "available"  # no agent: derive_status shows available
    db.add(pc)
    await db.commit()
    await pc_service.record_event(pc.id, "unit_created", {"name": name, "device_type": payload.device_type, "by": user.username})
    snapshot = await pc_service.push_pc(pc.id)  # fresh session: relationships always loaded
    return {"pc": snapshot}


@router.get("/{pc_id}")
async def get_pc(pc_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    pc = await pc_service.load_pc(db, pc_id)
    return {"pc": pc_to_dict(pc)}


@router.patch("/{pc_id}")
async def update_pc(
    pc_id: int,
    payload: PCUpdateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    pc = await pc_service.load_pc(db, pc_id)
    changes = payload.model_dump(exclude_unset=True)
    if changes.get("name") is not None:
        new_name = changes["name"].strip()
        if not new_name:
            raise AppError(422, "invalid_name", "PC name cannot be empty.")
        duplicate = (
            await db.scalars(select(PC).where(func.lower(PC.name) == new_name.lower(), PC.id != pc.id).limit(1))
        ).first()
        if duplicate:
            raise AppError(409, "name_taken", f"Another PC already uses the name '{new_name}'.")
        pc.name = new_name
    if changes.get("device_type") is not None:
        pc.device_type = changes["device_type"]
        if pc.device_type != DEVICE_TYPE_PC:
            # a console/TV seat has no agent state to keep
            pc.agent_locked = None
            pc.active_window = pc.active_app = None
    if "default_tier_id" in changes:
        tier_id = changes["default_tier_id"]
        if tier_id is not None:
            await pricing.get_tier(db, tier_id, active_only=False)
        pc.default_tier_id = tier_id
    if changes.get("sort_order") is not None:
        pc.sort_order = int(changes["sort_order"])
    if "plug_url" in changes:
        try:
            pc.plug_url = plug_service.normalize_plug_url(changes["plug_url"])
        except ValueError as exc:
            raise AppError(422, "invalid_plug_url", str(exc))
    if changes.get("is_hidden") is not None:
        pc.is_hidden = bool(changes["is_hidden"])
    await db.commit()
    await pc_service.broadcast_pc(pc)
    return {"pc": pc_to_dict(pc)}


@router.delete("/{pc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_pc(
    pc_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> Response:
    """Only PCs without history can be deleted; use PATCH is_hidden=true to retire one."""
    pc = await pc_service.load_pc(db, pc_id)
    has_history = (await db.scalars(select(Transaction.id).where(Transaction.pc_id == pc.id).limit(1))).first()
    if has_history:
        raise AppError(409, "pc_has_history", f"{pc.name} has transactions and cannot be deleted; hide it instead.")
    if pc_service.effective_session(pc) is not None:
        raise AppError(409, "session_active", f"{pc.name} has an active session.")
    await db.delete(pc)
    await db.commit()
    await pc_service.broadcast_message({"type": "pc_removed", "pc_id": pc_id})
    log.info("User %s deleted PC %s", user.username, pc.name)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{pc_id}/tv-token")
async def issue_tv_token(
    pc_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Issue (or replace) the token of a TV kiosk page. Regenerating invalidates
    the old link: a TV holding the previous token re-pairs itself."""
    pc = await pc_service.load_pc(db, pc_id)
    if pc.device_type == "pc":
        raise AppError(409, "not_tv_unit", f"{pc.name} is an agent PC and has no TV screen.")
    pc.tv_token = secrets.token_hex(16)
    await db.commit()
    await pc_service.record_event(pc.id, "tv_token_issued", {"by": user.username})
    snapshot = await pc_service.broadcast_pc(pc)
    return {"pc": snapshot, "tv_token": pc.tv_token}


@router.post("/{pc_id}/plug")
async def control_plug(
    pc_id: int,
    payload: PlugActionRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Manually switch the unit's smart plug (also the "does it work?" test)."""
    pc = await pc_service.load_pc(db, pc_id)
    if not pc.plug_url:
        raise AppError(409, "no_plug", f"{pc.name} has no smart plug URL configured.")
    ok, detail = await plug_service.set_plug(pc, on=payload.action == "on")
    await pc_service.broadcast_pc(pc)
    if not ok:
        raise AppError(502, "plug_failed", f"The plug did not answer: {detail}")
    return {"ok": True, "action": payload.action, "detail": detail}


@router.get("/{pc_id}/events")
async def pc_events(
    pc_id: int,
    limit: int = Query(default=30, ge=1, le=200),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await pc_service.load_pc(db, pc_id)  # 404 when unknown
    events = await pc_service.recent_events(db, pc_id, limit)
    return {
        "events": [
            {"id": e.id, "type": e.event_type, "detail": e.detail, "created_at": iso(e.created_at)}
            for e in events
        ]
    }


@router.post("/{pc_id}/sessions", status_code=status.HTTP_201_CREATED)
async def start_session(
    pc_id: int,
    payload: SessionStartRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    return await session_service.start_session(
        db, pc_id, payload.tier_id, payload.minutes, payload.note, user, payload.pay_method
    )


@router.post("/{pc_id}/lock")
async def lock_pc(
    pc_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict:
    """Force lock now: ends the active session (if any) and locks the agent."""
    return await session_service.force_lock(db, pc_id, user)


@router.post("/{pc_id}/shutdown")
async def shutdown_pc(
    pc_id: int,
    payload: ShutdownRequest | None = None,  # body optional: a bare POST shuts the PC down now
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    payload = payload or ShutdownRequest()
    return await session_service.shutdown_pc(db, pc_id, payload.delay_seconds, payload.restart, payload.message, user)


@router.post("/{pc_id}/ping")
async def ping_pc(
    pc_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict:
    pc = await pc_service.load_pc(db, pc_id)
    started = time.monotonic()
    reply = await pc_service.call_agent(pc, {"type": "ping", "nonce": secrets.token_hex(4)})
    return {
        "ok": True,
        "rtt_ms": round((time.monotonic() - started) * 1000),
        "agent_state": reply.get("state"),
        "server_time": iso(utcnow()),
    }


@router.get("/{pc_id}/screen")
async def remote_screen(
    pc_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> Response:
    """Ask the agent for one live frame (the dashboard polls this every 5 s)."""
    pc = await pc_service.load_pc(db, pc_id)
    reply = await pc_service.call_agent(
        pc,
        {
            "type": "screenshot_request",
            "request_id": secrets.token_hex(8),
            "max_width": settings.screenshot_max_width,
            "quality": settings.screenshot_quality,
        },
        timeout=settings.screenshot_timeout_seconds,
    )
    try:
        image = base64.b64decode(reply.get("image_base64") or "", validate=False)
    except (binascii.Error, ValueError):
        image = b""
    if len(image) < 100 or not image.startswith(b"\xff\xd8"):
        raise AppError(502, "bad_screenshot", f"{pc.name} returned an unusable screenshot.")
    headers = {
        "Cache-Control": "no-store, max-age=0",
        # HTTP headers are latin-1: window titles may contain any Unicode text, so keep ASCII only
        "X-Active-Window": str(reply.get("active_window") or pc.active_window or "")[:200].encode("ascii", "replace").decode("ascii"),
    }
    return Response(content=image, media_type="image/jpeg", headers=headers)
