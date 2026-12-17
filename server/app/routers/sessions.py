"""Session endpoints: extend, end, pause, resume, reduce time, bonus time, save time, move unit, accessories."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_db
from ..deps import get_current_user
from ..models import User
from ..schemas import (
    BonusTimeRequest,
    EndSessionRequest,
    ExtendSessionRequest,
    MoveUnitRequest,
    ReduceTimeRequest,
    SaveTimeRequest,
    SessionAccessoryRequest,
)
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
    payload: EndSessionRequest | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """End the session now (and bill open-billing if applicable) and lock the PC."""
    payload = payload or EndSessionRequest()
    return await session_service.end_session(
        db,
        session_id,
        payload.reason,
        user,
        pay_method=payload.pay_method,
        discount_amount=payload.discount_amount,
        discount_reason=payload.discount_reason,
    )


@router.post("/{session_id}/pause")
async def pause_session(
    session_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    return await session_service.pause_session(db, session_id, user)


@router.post("/{session_id}/resume")
async def resume_session(
    session_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    return await session_service.resume_session(db, session_id, user)


@router.post("/{session_id}/reduce")
async def reduce_time(
    session_id: int,
    payload: ReduceTimeRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    return await session_service.reduce_time(db, session_id, payload.minutes, payload.reason, user)


@router.post("/{session_id}/bonus")
async def bonus_time(
    session_id: int,
    payload: BonusTimeRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    return await session_service.bonus_time(db, session_id, payload.minutes, payload.reason, user)


@router.post("/{session_id}/save-time")
async def save_time(
    session_id: int,
    payload: SaveTimeRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    return await session_service.save_remaining_time(
        db, session_id, payload.member_id, payload.supervisor_pin, user
    )


@router.post("/{session_id}/move")
async def move_unit(
    session_id: int,
    payload: MoveUnitRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    return await session_service.move_unit(db, session_id, payload.target_pc_id, user)


@router.post("/{session_id}/accessories", status_code=201)
async def add_accessory(
    session_id: int,
    payload: SessionAccessoryRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    return await session_service.add_session_accessory(
        db, session_id, payload.accessory_id, payload.qty, payload.pay_method, user
    )
