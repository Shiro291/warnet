"""Shift endpoints: buka shift, tutup kas, history, laporan + printable report."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import SERVER_DIR, settings
from ..database import get_db
from ..deps import get_current_user
from ..errors import AppError
from ..models import Shift, User
from ..schemas import ShiftCloseRequest, ShiftOpenRequest
from ..services import shifts as shift_service
from .transactions import _receipt_user

router = APIRouter(prefix="/shifts", tags=["shifts"])
templates = Jinja2Templates(directory=str(SERVER_DIR / "app" / "templates"))


@router.post("", status_code=201)
async def open_shift(
    payload: ShiftOpenRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Start a cashier shift with `kas_awal` money in the drawer."""
    return await shift_service.open_shift(db, user, payload.kas_awal)


@router.get("/active")
async def active_shift(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """The open shift + its live kas_seharusnya, or shift: null when none is open."""
    shift = await shift_service.get_active_shift(db)
    if shift is None:
        return {"shift": None}
    report = await shift_service.shift_report(db, shift)
    return {"shift": report}


@router.post("/{shift_id}/tutup")
async def close_shift(
    shift_id: int,
    payload: ShiftCloseRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Close the shift with the counted cash; a non-zero selisih needs a catatan."""
    return await shift_service.close_shift(
        db, shift_id, user, payload.kas_fisik, payload.catatan, payload.kas_ditinggal
    )


@router.get("")
async def list_shifts(
    limit: int = Query(default=20, ge=1, le=100),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Shift history with each shift's omzet / pengeluaran / selisih."""
    return {"shifts": await shift_service.list_shifts(db, limit)}


@router.get("/{shift_id}/laporan")
async def shift_report(
    shift_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Full tutup kas report incl. the WhatsApp-ready text."""
    shift = await db.get(Shift, shift_id)
    if shift is None:
        raise AppError(404, "shift_not_found", "Shift does not exist.")
    return await shift_service.shift_report(db, shift)


@router.get("/{shift_id}/struk", response_class=HTMLResponse)
async def shift_struk(
    shift_id: int,
    request: Request,
    user: User = Depends(_receipt_user),
    db: AsyncSession = Depends(get_db),
) -> HTMLResponse:
    """Printable tutup kas report (opened in a new tab like the receipts)."""
    shift = await db.get(Shift, shift_id)
    if shift is None:
        raise AppError(404, "shift_not_found", "Shift does not exist.")
    report = await shift_service.shift_report(db, shift)
    from ..formatting import format_money

    return templates.TemplateResponse(
        request=request,
        name="shift_report.html",
        context={"r": report, "cafe_name": settings.cafe_name, "fm": format_money},
    )
