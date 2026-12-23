"""Finance, Inventory/Supplier, Tax (PBJT & PPh Final), Smart Analytics, Audit, Notifications, Settings & Backup."""
from __future__ import annotations

import csv
import io
import socket
import zipfile
from datetime import datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..database import get_db
from ..deps import require_owner, require_staff
from ..errors import AppError
from ..models import (
    Asset,
    AuditLog,
    Expense,
    Notification,
    Partner,
    PC,
    PlayboxRental,
    PosSale,
    PosSaleItem,
    Product,
    Purchase,
    Shift,
    StockMutation,
    Supplier,
    Transaction,
    User,
    utcnow,
)
from ..serializers import iso, shift_to_dict, transaction_to_dict
from ..services import audit as audit_service
from ..services import gdrive as gdrive_service
from ..services import shifts as shift_service

router = APIRouter(tags=["finance"])


def _row_dict(row: Any) -> dict[str, Any]:
    out = {}
    for c in row.__table__.columns:
        v = getattr(row, c.name)
        out[c.name] = iso(v) if isinstance(v, datetime) else v
    return out


# ---------- Suppliers, Purchases & Stock Opname ----------
class SupplierCreate(BaseModel):
    nama: str = Field(min_length=1, max_length=128)
    kontak: str | None = None
    alamat: str | None = None
    catatan: str | None = None


class PurchaseCreate(BaseModel):
    supplier_id: int | None = None
    supplier_nama: str | None = None
    product_id: int
    qty: int = Field(ge=1)
    harga_satuan: int = Field(ge=0)
    nota_no: str | None = None
    sumber_dana: str = "laci"


class OpnameRequest(BaseModel):
    product_id: int
    stok_fisik: int = Field(ge=0)
    keterangan: str | None = None


@router.get("/suppliers")
async def list_suppliers(user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    sups = (await db.scalars(select(Supplier).order_by(Supplier.nama))).all()
    purchases = (await db.scalars(select(Purchase).order_by(Purchase.purchased_at.desc()).limit(100))).all()
    mutations = (await db.scalars(select(StockMutation).order_by(StockMutation.created_at.desc()).limit(100))).all()
    return {
        "suppliers": [_row_dict(s) for s in sups],
        "purchases": [_row_dict(p) for p in purchases],
        "mutations": [_row_dict(m) for m in mutations],
    }


@router.post("/suppliers", status_code=201)
async def create_supplier(payload: SupplierCreate, user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    s = Supplier(**payload.model_dump())
    db.add(s)
    await db.commit()
    return {"supplier": _row_dict(s)}


@router.post("/purchases", status_code=201)
async def create_purchase(payload: PurchaseCreate, user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    prod = await db.get(Product, payload.product_id)
    if prod is None:
        raise AppError(404, "not_found", "Produk tidak ditemukan.")
    sup_name = payload.supplier_nama or "Umum"
    if payload.supplier_id:
        sup = await db.get(Supplier, payload.supplier_id)
        if sup:
            sup_name = sup.nama
    old_stok = prod.stok or 0
    new_stok = old_stok + payload.qty
    if new_stok > 0:
        prod.hpp = round(((old_stok * (prod.hpp or 0)) + (payload.qty * payload.harga_satuan)) / new_stok)
    prod.stok = new_stok
    total = payload.qty * payload.harga_satuan
    p = Purchase(
        supplier_id=payload.supplier_id,
        supplier_nama=sup_name,
        product_id=prod.id,
        product_nama=prod.nama,
        qty=payload.qty,
        harga_satuan=payload.harga_satuan,
        total=total,
        nota_no=payload.nota_no,
        sumber_dana=payload.sumber_dana,
        created_by=user.username,
    )
    db.add(p)
    db.add(StockMutation(
        product_id=prod.id, jenis="masuk", qty_delta=payload.qty, stok_akhir=new_stok,
        keterangan=f"Beli dari {sup_name} ({payload.nota_no or '-'})", created_by=user.username,
    ))
    await db.commit()
    return {"purchase": _row_dict(p), "new_stok": new_stok, "new_hpp": prod.hpp}


@router.post("/stock/opname")
async def stock_opname(payload: OpnameRequest, user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    prod = await db.get(Product, payload.product_id)
    if prod is None:
        raise AppError(404, "not_found", "Produk tidak ditemukan.")
    old_stok = prod.stok or 0
    delta = payload.stok_fisik - old_stok
    prod.stok = payload.stok_fisik
    db.add(StockMutation(
        product_id=prod.id, jenis="opname", qty_delta=delta, stok_akhir=payload.stok_fisik,
        keterangan=payload.keterangan or f"Opname ({old_stok} -> {payload.stok_fisik})", created_by=user.username,
    ))
    if delta < 0:
        await audit_service.record_audit(
            db, actor=user.username, action="stock_opname_loss", target=prod.nama,
            detail=f"Selisih {delta} unit", risk_points=min(20, abs(delta) * 2),
        )
    await db.commit()
    return {"product_id": prod.id, "old_stok": old_stok, "new_stok": payload.stok_fisik, "delta": delta}


# ---------- Shift Handover & Transaction Corrections ----------
class HandoverRequest(BaseModel):
    handover_to: str = Field(min_length=1, max_length=64)
    note: str | None = Field(default=None, max_length=255)


class VoidTxRequest(BaseModel):
    reason: str = Field(min_length=2, max_length=255)


class CorrectPayRequest(BaseModel):
    pay_method: str
    reason: str = Field(min_length=2, max_length=255)


@router.post("/shifts/handover")
async def shift_handover(payload: HandoverRequest, user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    shift = await shift_service.get_active_shift(db)
    if shift is None:
        raise AppError(409, "no_open_shift", "Tidak ada shift aktif.")
    shift.handover_to = payload.handover_to.strip()
    shift.handover_at = utcnow()
    shift.handover_note = payload.note
    await audit_service.record_audit(
        db, actor=user.username, action="shift_handover", target=f"Shift #{shift.id}",
        detail=f"Serah terima ke {shift.handover_to}",
    )
    await db.commit()
    return {"shift": shift_to_dict(shift)}


@router.post("/transactions/{tx_id}/void")
async def void_transaction(tx_id: int, payload: VoidTxRequest, user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    tx = await db.get(Transaction, tx_id)
    if tx is None:
        raise AppError(404, "not_found", "Transaksi tidak ditemukan.")
    tx.is_void = True
    tx.void_reason = payload.reason.strip()
    await audit_service.record_audit(
        db, actor=user.username, action="tx_void", target=f"TX #{tx.id} ({tx.pc_name})",
        detail=f"Rp{tx.amount_paid:,} - {tx.void_reason}", risk_points=15,
    )
    await audit_service.notify(
        db, category="keamanan", severity="warn",
        title=f"Pembatalan Transaksi #{tx.id}", body=f"{user.username}: Rp{tx.amount_paid:,} ({tx.void_reason})",
        link_tab="ledger",
    )
    await db.commit()
    return {"transaction": transaction_to_dict(tx)}


@router.post("/transactions/{tx_id}/correct-payment")
async def correct_payment(tx_id: int, payload: CorrectPayRequest, user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    tx = await db.get(Transaction, tx_id)
    if tx is None:
        raise AppError(404, "not_found", "Transaksi tidak ditemukan.")
    old = tx.pay_method
    tx.pay_method = payload.pay_method
    await audit_service.record_audit(
        db, actor=user.username, action="tx_correct_payment", target=f"TX #{tx.id}",
        detail=f"{old} -> {payload.pay_method} ({payload.reason})", risk_points=5,
    )
    await db.commit()
    return {"transaction": transaction_to_dict(tx)}


# ---------- Tax (PBJT & PPh Final UMKM 0.5%) ----------
async def _compute_tax(db: AsyncSession, year: int, month: int) -> dict[str, Any]:
    start = datetime(year, month, 1)
    end = datetime(year + 1, 1, 1) if month == 12 else datetime(year, month + 1, 1)
    year_start = datetime(year, 1, 1)

    txs = (await db.scalars(select(Transaction).where(Transaction.sold_at >= start, Transaction.sold_at < end, Transaction.is_void.is_(False)))).all()
    pos_sales = (await db.scalars(select(PosSale).where(PosSale.sold_at >= start, PosSale.sold_at < end))).all()
    playboxes = (await db.scalars(select(PlayboxRental).where(PlayboxRental.started_at >= start, PlayboxRental.started_at < end, PlayboxRental.status != "batal"))).all()

    omzet_sewa = sum(max(0, t.amount_paid) for t in txs if t.category != "aksesoris")
    omzet_aksesoris = sum(max(0, t.amount_paid) for t in txs if t.category == "aksesoris")
    omzet_fnb = sum(s.total for s in pos_sales)
    omzet_playbox = sum(p.total_biaya + p.denda for p in playboxes)

    pbjt_hiburan_pct = float(await audit_service.get_setting(db, "tax_pbjt_hiburan_pct", 10))
    pbjt_fnb_pct = float(await audit_service.get_setting(db, "tax_pbjt_fnb_pct", 10))
    pph_pct = float(await audit_service.get_setting(db, "tax_pph_umkm_pct", 0.5))
    inclusive = bool(await audit_service.get_setting(db, "tax_harga_termasuk", True))

    hiburan_gross = omzet_sewa + omzet_aksesoris
    if inclusive:
        pbjt_hiburan = round(hiburan_gross * pbjt_hiburan_pct / (100 + pbjt_hiburan_pct))
        dpp_hiburan = hiburan_gross - pbjt_hiburan
        pbjt_fnb = round(omzet_fnb * pbjt_fnb_pct / (100 + pbjt_fnb_pct))
        dpp_fnb = omzet_fnb - pbjt_fnb
    else:
        dpp_hiburan = hiburan_gross
        pbjt_hiburan = round(dpp_hiburan * pbjt_hiburan_pct / 100)
        dpp_fnb = omzet_fnb
        pbjt_fnb = round(dpp_fnb * pbjt_fnb_pct / 100)

    omzet_bulan = hiburan_gross + omzet_fnb + omzet_playbox

    # Cumulative year-to-date turnover for PPh Final UMKM 0.5%
    ytd_tx = (await db.scalar(select(func.coalesce(func.sum(Transaction.amount_paid), 0)).where(Transaction.sold_at >= year_start, Transaction.sold_at < end, Transaction.is_void.is_(False)))) or 0
    ytd_pos = (await db.scalar(select(func.coalesce(func.sum(PosSale.total), 0)).where(PosSale.sold_at >= year_start, PosSale.sold_at < end))) or 0
    ytd_total = int(ytd_tx) + int(ytd_pos)
    pph_umkm = round(omzet_bulan * pph_pct / 100) if ytd_total > 500_000_000 else 0

    return {
        "periode": f"{year:04d}-{month:02d}",
        "omzet_sewa": omzet_sewa,
        "omzet_aksesoris": omzet_aksesoris,
        "omzet_fnb": omzet_fnb,
        "omzet_playbox": omzet_playbox,
        "omzet_total": omzet_bulan,
        "dpp_hiburan": dpp_hiburan,
        "pbjt_hiburan": pbjt_hiburan,
        "dpp_fnb": dpp_fnb,
        "pbjt_fnb": pbjt_fnb,
        "ytd_omzet": ytd_total,
        "pph_final_umkm": pph_umkm,
        "kode_billing_pph": "411128-420",
    }


@router.get("/tax/summary")
async def tax_summary(
    year: int = Query(default_factory=lambda: utcnow().year),
    month: int = Query(default_factory=lambda: utcnow().month),
    user: User = Depends(require_staff),
    db: AsyncSession = Depends(get_db),
) -> dict:
    return await _compute_tax(db, year, month)


@router.get("/tax/sptpd.csv")
async def tax_csv(
    year: int = Query(default_factory=lambda: utcnow().year),
    month: int = Query(default_factory=lambda: utcnow().month),
    user: User = Depends(require_staff),
    db: AsyncSession = Depends(get_db),
) -> Response:
    data = await _compute_tax(db, year, month)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Metrik", "Nilai"])
    for k, v in data.items():
        w.writerow([k, v])
    return Response(
        content=buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="sptpd-{data["periode"]}.csv"'},
    )


# ---------- Finance: Neraca, F&B Profit, Monthly ----------
@router.get("/finance/summary")
async def finance_summary(user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    now = utcnow()
    month_start = datetime(now.year, now.month, 1)

    tx_total = int((await db.scalar(select(func.coalesce(func.sum(Transaction.amount_paid), 0)).where(Transaction.sold_at >= month_start, Transaction.is_void.is_(False)))) or 0)
    pos_total = int((await db.scalar(select(func.coalesce(func.sum(PosSale.total), 0)).where(PosSale.sold_at >= month_start))) or 0)
    exp_total = int((await db.scalar(select(func.coalesce(func.sum(Expense.jumlah), 0)).where(Expense.created_at >= month_start, Expense.status == "aktif"))) or 0)
    aset_total = int((await db.scalar(select(func.coalesce(func.sum(Asset.nilai_beli), 0)))) or 0)
    modal_mitra = int((await db.scalar(select(func.coalesce(func.sum(Partner.modal), 0)))) or 0)

    # F&B profit per product
    items = (await db.scalars(select(PosSaleItem))).all()
    prods = {p.id: p for p in (await db.scalars(select(Product))).all()}
    fnb_map: dict[str, dict[str, Any]] = {}
    total_hpp = 0
    for it in items:
        p = prods.get(it.product_id) if it.product_id else None
        hpp_unit = p.hpp if p else 0
        hpp_sum = hpp_unit * it.qty
        total_hpp += hpp_sum
        row = fnb_map.setdefault(it.nama, {"nama": it.nama, "qty": 0, "omzet": 0, "hpp": 0, "laba": 0})
        row["qty"] += it.qty
        row["omzet"] += it.subtotal
        row["hpp"] += hpp_sum
        row["laba"] = row["omzet"] - row["hpp"]

    laba_bersih = tx_total + pos_total - exp_total - total_hpp
    partners = (await db.scalars(select(Partner))).all()
    bagi_hasil = [
        {"nama": p.nama, "porsi_persen": p.porsi_persen, "modal": p.modal, "estimasi_bagian": round(max(0, laba_bersih) * p.porsi_persen / 100)}
        for p in partners
    ]

    return {
        "periode": f"{now.year:04d}-{now.month:02d}",
        "omzet_rental": tx_total,
        "omzet_fnb": pos_total,
        "hpp_fnb": total_hpp,
        "pengeluaran": exp_total,
        "laba_bersih": laba_bersih,
        "neraca": {
            "aset_tetap": aset_total,
            "kas_estimasi": max(0, tx_total + pos_total - exp_total),
            "modal_mitra": modal_mitra,
            "ekuitas_bersih": aset_total + max(0, laba_bersih),
        },
        "fnb_profit": sorted(fnb_map.values(), key=lambda x: x["omzet"], reverse=True),
        "bagi_hasil": bagi_hasil,
    }


# ---------- Analisa Pintar (100% offline rules, zero external AI) ----------
@router.get("/analytics/smart")
async def smart_analytics(user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    now = utcnow()
    since_30d = now - timedelta(days=30)
    audits = (await db.scalars(select(AuditLog).where(AuditLog.created_at >= since_30d))).all()
    shifts = (await db.scalars(select(Shift).where(Shift.opened_at >= since_30d, Shift.status == "tutup"))).all()

    actor_risk: dict[str, dict[str, Any]] = {}
    for a in audits:
        name = a.actor or "system"
        rec = actor_risk.setdefault(name, {"actor": name, "score": 0, "events": 0, "notes": []})
        rec["score"] = min(100, rec["score"] + a.risk_points)
        rec["events"] += 1
        if len(rec["notes"]) < 5:
            rec["notes"].append(f"{a.action}: {a.detail or a.target or ''}")
    for s in shifts:
        if s.selisih and s.selisih < 0:
            name = s.closed_by or "kasir"
            rec = actor_risk.setdefault(name, {"actor": name, "score": 0, "events": 0, "notes": []})
            rec["score"] = min(100, rec["score"] + 15)
            rec["events"] += 1
            rec["notes"].append(f"Selisih kas Rp{s.selisih:,}")

    month_start = datetime(now.year, now.month, 1)
    days_elapsed = max(1, (now - month_start).days + 1)
    days_in_month = 30
    rev_month = int((await db.scalar(select(func.coalesce(func.sum(Transaction.amount_paid), 0)).where(Transaction.sold_at >= month_start, Transaction.is_void.is_(False)))) or 0)
    pos_month = int((await db.scalar(select(func.coalesce(func.sum(PosSale.total), 0)).where(PosSale.sold_at >= month_start))) or 0)
    exp_month = int((await db.scalar(select(func.coalesce(func.sum(Expense.jumlah), 0)).where(Expense.created_at >= month_start, Expense.status == "aktif"))) or 0)
    total_rev = rev_month + pos_month
    daily_avg = total_rev // days_elapsed
    projected_month_end = daily_avg * days_in_month
    break_even_daily = exp_month // days_elapsed if exp_month > 0 else 0

    pcs = (await db.scalars(select(PC).where(PC.is_hidden.is_(False)))).all()
    dead_stock = [p.nama for p in (await db.scalars(select(Product).where(Product.is_active.is_(True), Product.stok.is_not(None), Product.stok <= 5))).all()]

    return {
        "fraud_audit": sorted(actor_risk.values(), key=lambda x: x["score"], reverse=True),
        "financial": {
            "omzet_bulan_ini": total_rev,
            "rata_rata_harian": daily_avg,
            "proyeksi_akhir_bulan": projected_month_end,
            "titik_impas_harian": break_even_daily,
            "pengeluaran_bulan_ini": exp_month,
        },
        "operational": {
            "total_unit": len(pcs),
            "stok_menipis": dead_stock,
        },
    }


# ---------- Audit Log & Notification Bell ----------
@router.get("/audit")
async def list_audit(limit: int = Query(default=100, ge=1, le=500), user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(limit))).all()
    return {"logs": [_row_dict(r) for r in rows]}


@router.get("/notifications")
async def list_notifications(user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(Notification).order_by(Notification.created_at.desc()).limit(100))).all()
    unread = sum(1 for r in rows if not r.is_read)
    return {"notifications": [_row_dict(r) for r in rows], "unread": unread}


@router.post("/notifications/read-all")
async def mark_notifications_read(user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(Notification).where(Notification.is_read.is_(False)))).all()
    for r in rows:
        r.is_read = True
    await db.commit()
    return {"ok": True}


# ---------- Settings, Backup ZIP & Mobile LAN Info ----------
@router.get("/settings")
async def get_settings(user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    data = await audit_service.get_all_settings(db)
    if user.role not in ("developer", "owner", "admin"):
        for k in audit_service.SENSITIVE_SETTING_KEYS:
            val = data.get(k)
            data[k] = "********" if val else ""
    return {"settings": data}


@router.put("/settings")
async def update_settings(payload: dict[str, Any], user: User = Depends(require_owner), db: AsyncSession = Depends(get_db)) -> dict:
    clean = {k: v for k, v in payload.items() if not (k in audit_service.SENSITIVE_SETTING_KEYS and v == "********")}
    updated = await audit_service.set_settings(db, clean)
    await db.commit()
    return {"settings": updated}


@router.get("/backup/download")
async def download_backup(user: User = Depends(require_staff)) -> Response:
    """Download a ZIP containing the SQLite database snapshot."""
    fname, zip_bytes = gdrive_service.build_backup_zip_bytes()
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


class GDriveClientRequest(BaseModel):
    client_id: str = Field(min_length=5, max_length=256)
    client_secret: str = Field(min_length=5, max_length=256)
    keep_count: int = Field(default=4, ge=1, le=30)


@router.get("/backup/gdrive")
async def gdrive_status(user: User = Depends(require_staff)) -> dict:
    return gdrive_service.status_summary()


@router.post("/backup/gdrive/client")
async def gdrive_save_client(payload: GDriveClientRequest, user: User = Depends(require_staff)) -> dict:
    gdrive_service.save_state({
        "client_id": payload.client_id.strip(),
        "client_secret": payload.client_secret.strip(),
        "keep_count": payload.keep_count,
    })
    return gdrive_service.status_summary()


@router.post("/backup/gdrive/connect")
async def gdrive_connect(user: User = Depends(require_staff)) -> dict:
    try:
        return gdrive_service.start_device_flow()
    except (ValueError, RuntimeError) as exc:
        raise AppError(400, "gdrive_connect_error", str(exc))


@router.post("/backup/gdrive/poll")
async def gdrive_poll(user: User = Depends(require_staff)) -> dict:
    try:
        return gdrive_service.poll_device_token()
    except (ValueError, RuntimeError) as exc:
        raise AppError(400, "gdrive_poll_error", str(exc))


@router.post("/backup/gdrive/upload")
async def gdrive_upload(user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    cafe = str(await audit_service.get_setting(db, "cafe_name", settings.cafe_name) or settings.cafe_name)
    try:
        return gdrive_service.upload_backup(cafe)
    except (ValueError, RuntimeError) as exc:
        raise AppError(400, "gdrive_upload_error", str(exc))


@router.post("/backup/gdrive/disconnect")
async def gdrive_disconnect(user: User = Depends(require_staff)) -> dict:
    return gdrive_service.disconnect()


@router.get("/network/info")
async def network_info(user: User = Depends(require_staff)) -> dict:
    """Return local LAN IP & mobile-friendly URLs so owner/kasir can open on HP via QR."""
    ips: list[str] = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ips.append(s.getsockname()[0])
    except Exception:
        pass
    if not ips:
        ips.append("127.0.0.1")
    primary = f"http://{ips[0]}:{settings.port}"
    return {
        "ips": ips,
        "port": settings.port,
        "dashboard_url": primary,
        "billboard_url": f"{primary}/billboard",
        "booking_url": f"{primary}/booking",
        "tv_kiosk_url": f"{primary}/tv",
    }
