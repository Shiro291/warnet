"""Pricing tiers: admin-managed hourly rates (any signed-in user can read them for the session dialog)."""
from __future__ import annotations

from fastapi import APIRouter, Depends, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_db
from ..deps import get_current_user, require_admin
from ..errors import AppError
from ..models import Pricing, Session, User
from ..schemas import PricingCreateRequest, PricingUpdateRequest
from ..serializers import pricing_to_dict
from ..services import pricing

router = APIRouter(prefix="/pricing", tags=["pricing"])


async def _unique_name(db: AsyncSession, name: str, exclude_id: int | None = None) -> str:
    name = name.strip()
    stmt = select(Pricing).where(func.lower(Pricing.tier_name) == name.lower())
    if exclude_id is not None:
        stmt = stmt.where(Pricing.id != exclude_id)
    if (await db.scalars(stmt.limit(1))).first():
        raise AppError(409, "tier_exists", f"A pricing tier named '{name}' already exists.")
    return name


@router.get("")
async def list_pricing(
    active_only: bool = True,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    tiers = await pricing.list_tiers(db, active_only=active_only)
    return {"tiers": [pricing_to_dict(t) for t in tiers]}


@router.get("/quote")
async def quote(
    minutes: int = 1,
    tier_id: int | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Price for a duration - the only place the rounding rule lives, so UI and ledger agree."""
    tier = await pricing.get_tier(db, tier_id) if tier_id is not None else None
    price_per_hour = tier.price_per_hour if tier else 0
    return {
        "minutes": minutes,
        "tier_id": tier.id if tier else None,
        "tier": tier.tier_name if tier else "Free",
        "price_per_hour": price_per_hour,
        "amount": pricing.compute_price(price_per_hour, minutes),
    }


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_tier(
    payload: PricingCreateRequest,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict:
    tier = Pricing(
        tier_name=await _unique_name(db, payload.tier_name),
        price_per_hour=payload.price_per_hour,
        note=payload.note,
        sort_order=payload.sort_order,
        is_active=payload.is_active,
    )
    db.add(tier)
    await db.commit()
    await pricing.broadcast_pricing_changed()
    return {"tier": pricing_to_dict(tier)}


@router.patch("/{tier_id}")
async def update_tier(
    tier_id: int,
    payload: PricingUpdateRequest,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict:
    tier = await pricing.get_tier(db, tier_id, active_only=False)
    changes = payload.model_dump(exclude_unset=True)
    if changes.get("tier_name"):
        tier.tier_name = await _unique_name(db, changes["tier_name"], exclude_id=tier_id)
    for field in ("price_per_hour", "note", "sort_order", "is_active"):
        if changes.get(field) is not None:
            setattr(tier, field, changes[field])
    await db.commit()
    await pricing.broadcast_pricing_changed()
    return {"tier": pricing_to_dict(tier)}


@router.delete("/{tier_id}")
async def deactivate_tier(
    tier_id: int, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
) -> dict:
    """Tier stays in the ledger (transactions store its name); it just leaves the menus."""
    tier = await pricing.get_tier(db, tier_id, active_only=False)
    tier.is_active = False
    await db.commit()
    await pricing.broadcast_pricing_changed()
    in_use = (
        await db.scalars(
            select(Session.id).where(Session.status == "active", Session.tier_id == tier_id).limit(1)
        )
    ).first()
    return {"tier": pricing_to_dict(tier), "in_use": in_use is not None}
