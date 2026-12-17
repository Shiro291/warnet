"""Pricing: price computation, tier lookups."""
from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..errors import AppError
from ..models import Pricing, utcnow
from ..serializers import pricing_to_dict
from . import pcs as pc_service

MAX_MINUTES = 24 * 60


def compute_price(price_per_hour: int, minutes: int) -> int:
    """price = round(price_per_hour * minutes / 60) to the nearest `pricing_round_to` unit."""
    if minutes <= 0 or price_per_hour <= 0:
        return 0
    raw = Decimal(price_per_hour) * Decimal(minutes) / Decimal(60)
    unit = Decimal(settings.pricing_round_to)
    return int((raw / unit).quantize(Decimal("1"), rounding=ROUND_HALF_UP) * unit)


async def get_tier(db: AsyncSession, tier_id: int, active_only: bool = True) -> Pricing:
    tier = await db.get(Pricing, tier_id)
    if tier is None:
        raise AppError(404, "tier_not_found", f"Pricing tier #{tier_id} does not exist.")
    if active_only and not tier.is_active:
        raise AppError(409, "tier_inactive", f"Pricing tier '{tier.tier_name}' is disabled.")
    return tier


async def list_tiers(db: AsyncSession, active_only: bool = True) -> list[Pricing]:
    stmt = select(Pricing).order_by(Pricing.sort_order, Pricing.price_per_hour)
    if active_only:
        stmt = stmt.where(Pricing.is_active.is_(True))
    return list((await db.scalars(stmt)).all())


def tier_to_dict(tier: Pricing) -> dict:
    return pricing_to_dict(tier)


async def broadcast_pricing_changed() -> None:
    await pc_service.broadcast_message({"type": "pricing_changed", "at": utcnow().isoformat() + "Z"})


def validate_minutes(minutes: int) -> int:
    if not 1 <= minutes <= MAX_MINUTES:
        raise AppError(422, "invalid_minutes", f"Duration must be between 1 and {MAX_MINUTES} minutes.")
    return minutes
