"""Ledger: list/export transactions and render the printable receipt."""
from __future__ import annotations

import csv
import io
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import HTMLResponse, Response
from fastapi.templating import Jinja2Templates
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import SERVER_DIR, settings
from ..database import get_db
from ..deps import require_staff
from ..errors import AppError
from ..formatting import format_money
from ..models import Transaction, User
from ..security import decode_token
from ..serializers import transaction_to_dict
from ..services import reports
from .auth import get_ws_user

router = APIRouter(prefix="/transactions", tags=["transactions"])
templates = Jinja2Templates(directory=str(SERVER_DIR / "app" / "templates"))
log = logging.getLogger("warnet.transactions")

KIND_LABEL = {"sale": "Session", "add_time": "Add time", "free": "Free / maintenance"}


def _local(value: datetime | None) -> datetime:
    return value.replace(tzinfo=timezone.utc).astimezone(reports.local_tz())


def duration_label(minutes: int) -> str:
    hours, rest = divmod(int(minutes), 60)
    if hours and rest:
        return f"{hours} h {rest} min"
    return f"{hours} h" if hours else f"{rest} min"


def _filters(
    date: str | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
    pc_id: int | None = None,
    kind: str | None = None,
) -> list:
    clauses = []
    if date:
        start, end = reports.day_bounds(reports.parse_day(date))
        clauses += [Transaction.sold_at >= start, Transaction.sold_at < end]
    if from_date:
        clauses.append(Transaction.sold_at >= reports.day_bounds(reports.parse_day(from_date))[0])
    if to_date:
        clauses.append(Transaction.sold_at < reports.day_bounds(reports.parse_day(to_date))[1])
    if pc_id:
        clauses.append(Transaction.pc_id == pc_id)
    if kind:
        clauses.append(Transaction.kind == kind)
    return clauses


async def _receipt_user(request: Request, db: AsyncSession = Depends(get_db)) -> User:
    """Receipt pages are opened in a new tab (no Authorization header): accept ?token= as well."""
    token = request.query_params.get("token")
    if token:
        user = await get_ws_user(token)
        if user is not None:
            return user
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        try:
            payload = decode_token(header[7:].strip())
            user = await db.get(User, int(payload["sub"]))
            if user is not None and user.is_active:
                return user
        except Exception:  # invalid/expired token -> 401 below
            pass
    raise AppError(401, "unauthorized", "Sign in to view receipts.")


@router.get("")
async def list_transactions(
    date: str | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
    pc_id: int | None = None,
    kind: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(require_staff),
    db: AsyncSession = Depends(get_db),
) -> dict:
    clauses = _filters(date, from_date, to_date, pc_id, kind)
    total = (await db.scalars(select(func.count()).select_from(Transaction).where(*clauses))).first() or 0
    rows = (
        await db.scalars(
            select(Transaction)
            .where(*clauses)
            .order_by(Transaction.sold_at.desc(), Transaction.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return {"items": [transaction_to_dict(t) for t in rows], "total": total, "limit": limit, "offset": offset}


@router.get("/export.csv")
async def export_csv(
    date: str | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
    pc_id: int | None = None,
    kind: str | None = None,
    token: str | None = None,  # accepted for browser/CSV links; ignored by the header-based client
    user: User = Depends(_receipt_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    clauses = _filters(date, from_date, to_date, pc_id, kind)
    rows = (
        await db.scalars(
            select(Transaction).where(*clauses).order_by(Transaction.sold_at.asc(), Transaction.id.asc())
        )
    ).all()
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow(
        ["id", "sold_at", "pc", "type", "tier", "price_per_hour", "minutes", "amount", "cashier", "session_id", "note"]
    )
    for t in rows:
        writer.writerow(
            [
                t.id,
                _local(t.sold_at).strftime("%Y-%m-%d %H:%M:%S"),
                t.pc_name,
                t.kind,
                t.tier,
                t.price_per_hour,
                t.duration_minutes,
                t.amount_paid,
                t.cashier or "",
                t.session_id or "",
                t.note or "",
            ]
        )
    if date:
        name = f"warnet-transactions-{date}.csv"
    elif from_date or to_date:
        name = f"warnet-transactions-{from_date or 'start'}-to-{to_date or 'now'}.csv"
    else:
        name = "warnet-transactions-all.csv"
    # BOM so Excel opens UTF-8 text correctly
    return Response(
        "\ufeff" + buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"},
    )


@router.get("/{tx_id}")
async def get_transaction(
    tx_id: int, user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)
) -> dict:
    tx = await db.get(Transaction, tx_id)
    if tx is None:
        raise AppError(404, "transaction_not_found", "Transaction does not exist.")
    return {"transaction": transaction_to_dict(tx)}


@router.get("/{tx_id}/receipt", response_class=HTMLResponse)
async def receipt(
    request: Request,
    tx_id: int,
    auto: int = 0,
    user: User = Depends(_receipt_user),
    db: AsyncSession = Depends(get_db),
) -> HTMLResponse:
    """Simple thermal-style receipt: cafe header, date, time, PC number, duration, price."""
    tx = await db.get(Transaction, tx_id)
    if tx is None:
        raise AppError(404, "transaction_not_found", "Transaction does not exist.")
    local = _local(tx.sold_at)
    return templates.TemplateResponse(
        request=request,
        name="receipt.html",
        context={
            "cafe_name": settings.cafe_name,
            "cafe_address": settings.cafe_address,
            "cafe_phone": settings.cafe_phone,
            "receipt_no": f"{tx.id:06d}",
            "date": local.strftime("%d %b %Y"),
            "time": local.strftime("%H:%M:%S"),
            "timezone": local.tzname() or settings.timezone,
            "pc": tx.pc_name,
            "kind": KIND_LABEL.get(tx.kind, tx.kind),
            "start": _local(tx.start_time).strftime("%H:%M") if tx.start_time else "-",
            "end": _local(tx.end_time).strftime("%H:%M") if tx.end_time else "-",
            "tier": tx.tier,
            "duration": duration_label(tx.duration_minutes),
            "price_per_hour": format_money(tx.price_per_hour),
            "amount": format_money(tx.amount_paid),
            "pay_method": (tx.pay_method or "tunai").upper(),
            "pay_label": {"tunai": "Tunai (Cash)", "qris": "QRIS — PREMIUM GAMING - GAME (NMID ID1026670759228)", "transfer": "Transfer", "saldo": "Saldo Member"}.get((tx.pay_method or "tunai").lower(), (tx.pay_method or "tunai").upper()),
            "cashier": tx.cashier or "-",
            "footer": settings.receipt_footer,
            "auto_print": bool(auto),
        },
    )
