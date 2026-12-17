"""Report aggregation (daily income, series, breakdowns). All sums are exact integers."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from zoneinfo import ZoneInfo

from ..config import settings
from ..models import PosSale, Transaction, utcnow

CHART_DAYS_DEFAULT = 14
CHART_DAYS_MAX = 90


def local_tz() -> ZoneInfo:
    return ZoneInfo(settings.timezone)


def today_local() -> date:
    return utcnow().replace(tzinfo=timezone.utc).astimezone(local_tz()).date()


def parse_day(value: str) -> date:
    try:
        return date.fromisoformat(value)
    except ValueError:
        from ..errors import AppError

        raise AppError(422, "invalid_date", "Dates must be written as YYYY-MM-DD.")


def day_bounds(day: date) -> tuple[datetime, datetime]:
    """[start, end) of one local calendar day, expressed as naive UTC for the DB."""
    tz = local_tz()
    start = datetime.combine(day, time.min, tzinfo=tz).astimezone(timezone.utc).replace(tzinfo=None)
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=tz).astimezone(timezone.utc).replace(tzinfo=None)
    return start, end


def _empty_summary() -> dict[str, Any]:
    return {
        "total_amount": 0,
        "transaction_count": 0,
        "session_count": 0,
        "minutes_sold": 0,
        "by_tier": [],
        "by_pc": [],
        "by_hour": [0] * 24,
        # counter sales (POS) reported separately, like the EXE's sewa vs F&B split
        "fnb_amount": 0,
        "fnb_count": 0,
        "fnb_tunai": 0,
        "fnb_qris": 0,
    }


async def summarize_range(db: AsyncSession, start_utc: datetime, end_utc: datetime) -> dict[str, Any]:
    """Sum the ledger rows sold in [start_utc, end_utc)."""
    rows = (
        await db.execute(
            select(
                Transaction.kind,
                Transaction.tier,
                Transaction.amount_paid,
                Transaction.duration_minutes,
                Transaction.pc_id,
                Transaction.pc_name,
                Transaction.sold_at,
            ).where(Transaction.sold_at >= start_utc, Transaction.sold_at < end_utc)
        )
    ).all()

    summary = _empty_summary()
    by_tier: dict[str, dict[str, Any]] = defaultdict(lambda: {"amount": 0, "count": 0, "minutes": 0})
    by_pc: dict[int, dict[str, Any]] = defaultdict(lambda: {"amount": 0, "count": 0})
    names: dict[int, str] = {}
    tz = local_tz()
    for kind, tier, amount, minutes, pc_id, pc_name, sold_at in rows:
        summary["total_amount"] += amount
        summary["transaction_count"] += 1
        if kind in ("sale", "free"):
            summary["session_count"] += 1
        summary["minutes_sold"] += minutes or 0
        t = by_tier[tier or "-"]
        t["amount"] += amount
        t["count"] += 1
        t["minutes"] += minutes or 0
        p = by_pc[pc_id]
        p["amount"] += amount
        p["count"] += 1
        names[pc_id] = pc_name
        summary["by_hour"][sold_at.replace(tzinfo=timezone.utc).astimezone(tz).hour] += amount

    summary["by_tier"] = [{"tier": name, **v} for name, v in sorted(by_tier.items(), key=lambda kv: -kv[1]["amount"])]
    summary["by_pc"] = [
        {"pc_id": pc_id, "pc_name": names[pc_id], **v} for pc_id, v in sorted(by_pc.items(), key=lambda kv: -kv[1]["amount"])
    ]

    pos_rows = (
        await db.execute(
            select(PosSale.pay_method, PosSale.total).where(
                PosSale.sold_at >= start_utc, PosSale.sold_at < end_utc
            )
        )
    ).all()
    for pay, total in pos_rows:
        summary["fnb_amount"] += total or 0
        summary["fnb_count"] += 1
        if pay == "qris":
            summary["fnb_qris"] += total or 0
        else:
            summary["fnb_tunai"] += total or 0
    summary["grand_total"] = summary["total_amount"] + summary["fnb_amount"]
    return summary


async def today_summary(db: AsyncSession) -> dict[str, Any]:
    day = today_local()
    summary = await summarize_range(db, *day_bounds(day))
    summary["date"] = day.isoformat()
    return summary


async def daily_report(db: AsyncSession, day: date) -> dict[str, Any]:
    start, end = day_bounds(day)
    summary = await summarize_range(db, start, end)
    return {
        "date": day.isoformat(),
        "timezone": settings.timezone,
        "range": {"start": start.replace(tzinfo=timezone.utc).isoformat(), "end": end.replace(tzinfo=timezone.utc).isoformat()},
        **summary,
    }


async def daily_series(db: AsyncSession, end_day: date, days: int) -> list[dict[str, Any]]:
    """Totals per local day ending at end_day (inclusive), oldest first."""
    out: list[dict[str, Any]] = []
    for offset in range(days - 1, -1, -1):
        day = end_day - timedelta(days=offset)
        s = await summarize_range(db, *day_bounds(day))
        out.append({"date": day.isoformat(), "amount": s["grand_total"], "transactions": s["transaction_count"] + s["fnb_count"]})
    return out
