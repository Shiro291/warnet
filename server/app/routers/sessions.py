"""Session endpoints: add time and end a running session."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_db
from ..deps import get_current_user
from ..models import User
from ..schemas import EndSessionRequest, ExtendSessionRequest
from ..services import sessions as session_service

router = APIRouter(prefix="/sessions", tags=["sessions"])


@router.post("/{session_id}/extend", status_code=201)
async def extend_session(
    session_id: int,
    payload: ExtendSessionRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Add time: charges `minutes` at the session's rate and pushes the new expiry to the agent."""
    return await session_service.extend_session(
        db, session_id, payload.minutes, payload.tier_id, payload.note, user, payload.pay_method
    )


@router.post("/{session_id}/end")
async def end_session(
    session_id: int,
    payload: EndSessionRequest | None = None,  # body optional: an empty POST simply ends the session
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """End the session now and lock the PC. Works even when the PC is offline (it syncs on reconnect)."""
    payload = payload or EndSessionRequest()
    return await session_service.end_session(db, session_id, payload.reason, user)
