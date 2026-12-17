"""Report endpoints: daily income and a per-day series for the chart."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_db
from ..deps import get_current_user
from ..formatting import display_settings
from ..models import User
from ..services import reports

router = APIRouter(prefix="/reports", tags=["reports"])


@router.get("/daily")
async def daily(
    date: str | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Income of one day (default: today, server time zone) with tier / PC / hour breakdowns."""
    report = await reports.daily_report(db, reports.parse_day(date) if date else reports.today_local())
    report["meta"] = display_settings()
    return report


@router.get("/series")
async def series(
    days: int = Query(default=reports.CHART_DAYS_DEFAULT, ge=1, le=reports.CHART_DAYS_MAX),
    end: str | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Per-day totals of the last `days` days ending at `end` (default today), oldest first."""
    end_day = reports.parse_day(end) if end else reports.today_local()
    data = await reports.daily_series(db, end_day, days)
    return {"days": data, "meta": display_settings(), "total": sum(d["amount"] for d in data)}
