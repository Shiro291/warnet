"""Shift lifecycle: buka, live breakdown, tutup kas (laporan + teks WhatsApp).

kas_seharusnya = kas_awal + sewa tunai + F&B tunai - pengeluaran kas laci.
A non-zero selisih (fisik - seharusnya) requires a catatan — the same rule the
Delta Billing HuB cash-closing applies. Sales/expenses carry shift_id, so a
forgotten shift that crosses midnight still counts exactly its own rows and is
flagged "shift lintas hari" in the report.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..config import settings
from ..errors import AppError
from ..formatting import format_money
from ..models import (
    EXPENSE_LABELS,
    EXPENSE_LACI,
    PAY_QRIS,
    PAY_TUNAI,
    SHIFT_CLOSED,
    SHIFT_OPEN,
    Expense,
    PosSale,
    PosSaleItem,
    Shift,
    Transaction,
    User,
    utcnow,
)
from ..serializers import shift_to_dict
from . import reports


async def get_active_shift(db: AsyncSession) -> Shift | None:
    return (
        await db.scalars(
            select(Shift).where(Shift.status == SHIFT_OPEN).order_by(Shift.id.desc()).limit(1)
        )
    ).first()


async def _openers(db: AsyncSession) -> dict[int, str]:
    """usernames of the cashiers who opened each shift (one query, for the lists)."""
    from ..models import User as UserModel

    rows = (
        await db.execute(select(Shift.id, UserModel.username).join(UserModel, Shift.opened_by == UserModel.id))
    ).all()
    return dict(rows)


async def open_shift(db: AsyncSession, user: User, kas_awal: int) -> dict:
    active = await get_active_shift(db)
    if active is not None:
        raise AppError(409, "shift_open", f"Shift #{active.id} is still open - close it (tutup kas) first.")
    shift = Shift(opened_by=user.id, kas_awal=kas_awal, status=SHIFT_OPEN, opened_at=utcnow())
    db.add(shift)
    await db.commit()
    return {"shift": shift_to_dict(shift, user.username), "breakdown": await shift_breakdown(db, shift)}


async def shift_breakdown(db: AsyncSession, shift: Shift) -> dict[str, Any]:
    """Everything that happened inside this shift, straight off the ledger rows."""
    rows = (
        await db.execute(
            select(Transaction.pay_method, Transaction.amount_paid, Transaction.duration_minutes).where(
                Transaction.shift_id == shift.id
            )
        )
    ).all()
    sewa_tunai = sewa_qris = sewa_non_tunai = sewa_minutes = 0
    sewa_count = 0
    for pay, amount, minutes in rows:
        sewa_count += 1
        sewa_minutes += minutes or 0
        if pay == PAY_QRIS:
            sewa_qris += amount
        elif pay == PAY_TUNAI:
            sewa_tunai += amount
        else:
            sewa_non_tunai += amount

    pos = (
        await db.execute(
            select(PosSale.pay_method, func.count(PosSale.id), func.sum(PosSale.total)).where(
                PosSale.shift_id == shift.id
            ).group_by(PosSale.pay_method)
        )
    ).all()
    fnb_tunai = fnb_qris = fnb_non_tunai = fnb_count = 0
    for pay, count, total in pos:
        fnb_count += count
        if pay == PAY_QRIS:
            fnb_qris += total or 0
        elif pay == PAY_TUNAI:
            fnb_tunai += total or 0
        else:
            fnb_non_tunai += total or 0

    expenses = (
        await db.scalars(
            select(Expense).where(Expense.shift_id == shift.id, Expense.status == "aktif").order_by(Expense.id)
        )
    ).all()
    pengeluaran_laci = sum(e.jumlah for e in expenses if e.sumber == EXPENSE_LACI)
    pengeluaran_rekening = sum(e.jumlah for e in expenses if e.sumber != EXPENSE_LACI)

    return {
        "sewa_tunai": sewa_tunai,
        "sewa_qris": sewa_qris,
        "sewa_non_tunai": sewa_non_tunai,
        "sewa_count": sewa_count,
        "sewa_minutes": sewa_minutes,
        "fnb_tunai": fnb_tunai,
        "fnb_qris": fnb_qris,
        "fnb_non_tunai": fnb_non_tunai,
        "fnb_count": fnb_count,
        "pengeluaran_laci": pengeluaran_laci,
        "pengeluaran_rekening": pengeluaran_rekening,
        "pengeluaran": [
            {
                "kategori": e.kategori,
                "kategori_label": EXPENSE_LABELS.get(e.kategori, e.kategori),
                "jumlah": e.jumlah,
                "keterangan": e.keterangan,
                "sumber": e.sumber,
            }
            for e in expenses
        ],
        "kas_seharusnya": shift.kas_awal + sewa_tunai + fnb_tunai - pengeluaran_laci,
    }


async def close_shift(
    db: AsyncSession,
    shift_id: int,
    user: User,
    kas_fisik: int,
    catatan: str | None,
    kas_ditinggal: int | None,
) -> dict:
    shift = await db.get(Shift, shift_id)
    if shift is None:
        raise AppError(404, "shift_not_found", "Shift does not exist.")
    if shift.status != SHIFT_OPEN:
        raise AppError(409, "shift_closed", f"Shift #{shift.id} is already closed.")
    breakdown = await shift_breakdown(db, shift)
    seharusnya = breakdown["kas_seharusnya"]
    selisih = kas_fisik - seharusnya
    if selisih != 0 and not (catatan or "").strip():
        raise AppError(
            422,
            "selisih_needs_catatan",
            f"Ada selisih kas {format_money(selisih)} (fisik vs seharusnya) - isi keterangan dulu.",
        )
    ditinggal = max(0, min(kas_ditinggal or 0, kas_fisik))
    shift.status = SHIFT_CLOSED
    shift.closed_at = utcnow()
    shift.kas_fisik = kas_fisik
    shift.kas_seharusnya = seharusnya
    shift.selisih = selisih
    shift.kas_ditinggal = ditinggal
    shift.setoran = kas_fisik - ditinggal
    shift.catatan = (catatan or "").strip() or None
    shift.closed_by = user.username
    await db.commit()
    return await shift_report(db, shift)


def _local(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc).astimezone(reports.local_tz())


async def shift_report(db: AsyncSession, shift: Shift) -> dict[str, Any]:
    """The full tutup kas report (works for an open shift too: live numbers)."""
    breakdown = await shift_breakdown(db, shift)
    omzet = (
        breakdown["sewa_tunai"] + breakdown["sewa_qris"] + breakdown["sewa_non_tunai"]
        + breakdown["fnb_tunai"] + breakdown["fnb_qris"] + breakdown["fnb_non_tunai"]
    )
    opened_local, closed_local = _local(shift.opened_at), _local(shift.closed_at or utcnow())
    lintas_hari = opened_local.date() != closed_local.date()
    durasi_jam = round((closed_local - opened_local).total_seconds() / 3600, 1)
    if shift.opened_by is not None:
        opener = await db.get(User, shift.opened_by)
        opened_by = opener.username if opener else None
    else:
        opened_by = None
    report = {
        **shift_to_dict(shift, opened_by),
        "cafe_name": settings.cafe_name,
        "timezone": settings.timezone,
        "opened_at_local": opened_local.strftime("%d %b %Y %H:%M"),
        "closed_at_local": closed_local.strftime("%d %b %Y %H:%M"),
        "lintas_hari": lintas_hari,
        "durasi_jam": durasi_jam,
        "omzet": omzet,
        **breakdown,
        "omzet_bersih": omzet - breakdown["pengeluaran_laci"] - breakdown["pengeluaran_rekening"],
    }
    report["wa_text"] = wa_text(report)
    return report


def wa_text(r: dict[str, Any]) -> str:
    """WhatsApp-ready tutup kas message, matching what the EXE sends to Telegram/WA."""
    money = format_money
    lines = [
        f"*TUTUP KAS - {r['cafe_name']}*",
        f"Shift #{r['id']} - {r['opened_at_local']} s.d. {r['closed_at_local']} ({r['durasi_jam']} jam)",
    ]
    if r["lintas_hari"]:
        lines.append("_(shift lintas hari - tutup kas terlewat)_")
    lines += [
        f"Kasir: {r.get('closed_by') or r.get('opened_by') or '-'}",
        "",
        f"Sewa: {money(r['sewa_tunai'] + r['sewa_qris'])} ({r['sewa_count']} sesi, {r['sewa_minutes']} menit)",
        f"F&B: {money(r['fnb_tunai'] + r['fnb_qris'])} ({r['fnb_count']} struk)",
        f"Omzet: {money(r['omzet'])}",
        f"  tunai {money(r['sewa_tunai'] + r['fnb_tunai'])} / QRIS {money(r['sewa_qris'] + r['fnb_qris'])}",
        "",
        f"Pengeluaran: {money(r['pengeluaran_laci'] + r['pengeluaran_rekening'])}"
        + (f" ({', '.join(e['kategori_label'] + ' ' + money(e['jumlah']) for e in r['pengeluaran'])})" if r["pengeluaran"] else ""),
        f"Kas awal: {money(r['kas_awal'])}",
        f"Seharusnya: {money(r['kas_seharusnya'] if r['kas_seharusnya'] is not None else r['sewa_tunai'] + r['fnb_tunai'] + r['kas_awal'] - r['pengeluaran_laci'])}",
    ]
    if r["status"] == SHIFT_CLOSED:
        lines += [
            f"Fisik dihitung: {money(r['kas_fisik'])}",
            f"Selisih: {money(r['selisih'])}" + (f" - {r['catatan']}" if r["catatan"] else ""),
            f"Ditinggal: {money(r['kas_ditinggal'])} / Setoran: {money(r['setoran'])}",
        ]
    else:
        lines.append("(shift masih buka - angka di atas masih berjalan)")
    return "\n".join(lines)


async def list_shifts(db: AsyncSession, limit: int = 20) -> list[dict[str, Any]]:
    shifts = (
        await db.scalars(select(Shift).order_by(Shift.id.desc()).limit(limit))
    ).all()
    openers = await _openers(db)
    out = []
    for shift in shifts:
        breakdown = await shift_breakdown(db, shift)
        out.append(
            {
                **shift_to_dict(shift, openers.get(shift.id)),
                "omzet": breakdown["sewa_tunai"] + breakdown["sewa_qris"] + breakdown["sewa_non_tunai"] + breakdown["fnb_tunai"] + breakdown["fnb_qris"] + breakdown["fnb_non_tunai"],
                "sewa": breakdown["sewa_tunai"] + breakdown["sewa_qris"] + breakdown["sewa_non_tunai"],
                "fnb": breakdown["fnb_tunai"] + breakdown["fnb_qris"] + breakdown["fnb_non_tunai"],
                "pengeluaran": breakdown["pengeluaran_laci"] + breakdown["pengeluaran_rekening"],
            }
        )
    return out


async def recent_pos_sales(db: AsyncSession, limit: int = 10) -> list[dict[str, Any]]:
    from ..serializers import pos_sale_to_dict

    sales = (
        await db.scalars(
            select(PosSale).options(selectinload(PosSale.items)).order_by(PosSale.id.desc()).limit(limit)
        )
    ).all()
    return [pos_sale_to_dict(s, s.items) for s in sales]
