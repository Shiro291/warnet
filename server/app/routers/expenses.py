"""Pengeluaran (expenses): money out during a shift, from the drawer or the bank."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_db
from ..deps import get_current_user, require_admin
from ..errors import AppError
from ..models import Expense, User
from ..schemas import ExpenseCreateRequest, ExpenseVoidRequest
from ..serializers import expense_to_dict
from ..services import shifts as shift_service

router = APIRouter(prefix="/expenses", tags=["expenses"])


@router.post("", status_code=201)
async def create_expense(
    payload: ExpenseCreateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Record an expense; it lowers kas_seharusnya of the running shift when sumber=laci."""
    shift = await shift_service.get_active_shift(db)
    if shift is None and payload.sumber == "laci":
        raise AppError(
            409, "no_shift", "No shift is open. Open a shift first (tutup kas counts drawer expenses)."
        )
    expense = Expense(
        shift_id=shift.id if shift else None,
        kategori=payload.kategori,
        jumlah=payload.jumlah,
        keterangan=(payload.keterangan or "").strip() or None,
        sumber=payload.sumber,
        created_by=user.username,
    )
    db.add(expense)
    await db.commit()
    return {"expense": expense_to_dict(expense)}


@router.get("")
async def list_expenses(
    shift_id: int | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    query = select(Expense).order_by(Expense.id.desc()).limit(limit)
    if shift_id:
        query = query.where(Expense.shift_id == shift_id)
    rows = (await db.scalars(query)).all()
    return {"expenses": [expense_to_dict(e) for e in rows]}


@router.post("/{expense_id}/batal")
async def void_expense(
    expense_id: int,
    payload: ExpenseVoidRequest,
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Void a wrongly typed expense (kept in the ledger with the reason)."""
    expense = await db.get(Expense, expense_id)
    if expense is None:
        raise AppError(404, "expense_not_found", "Expense does not exist.")
    if expense.status == "batal":
        raise AppError(409, "expense_void", "This expense is already voided.")
    expense.status = "batal"
    expense.alasan_batal = payload.alasan.strip()
    await db.commit()
    return {"expense": expense_to_dict(expense)}
