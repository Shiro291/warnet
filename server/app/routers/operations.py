"""Operations router: Members, Vouchers, Accessories, Bookings, Queue, Playbox, Tournaments, HR, Assets, Games, Ads."""
from __future__ import annotations

import secrets
from datetime import datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_db
from ..deps import get_current_user
from ..errors import AppError
from ..models import (
    Accessory,
    Asset,
    Attendance,
    Booking,
    Employee,
    Kasbon,
    LoungeQueue,
    MaintenanceLog,
    Member,
    MemberMutasi,
    Partner,
    Payroll,
    PC,
    PCGame,
    PlayboxRental,
    PlayboxUnit,
    TVAdSlide,
    Tournament,
    TournamentMatch,
    TournamentParticipant,
    User,
    Voucher,
    utcnow,
)
from ..security import hash_password
from ..serializers import iso
from ..services import audit as audit_service

router = APIRouter(tags=["operations"])


def _row_dict(row: Any) -> dict[str, Any]:
    out = {}
    for c in row.__table__.columns:
        v = getattr(row, c.name)
        out[c.name] = iso(v) if isinstance(v, datetime) else v
    return out


# ---------- Staff PIN ----------
class SetPinRequest(BaseModel):
    pin: str = Field(min_length=4, max_length=12, pattern=r"^[0-9]+$")


@router.post("/auth/pin")
async def set_my_pin(
    payload: SetPinRequest, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict:
    user.pin_hash = hash_password(payload.pin)
    await db.commit()
    return {"ok": True}


# ---------- Members ----------
class MemberCreate(BaseModel):
    nama: str = Field(min_length=1, max_length=128)
    hp: str | None = Field(default=None, max_length=32)
    email: str | None = Field(default=None, max_length=128)
    tier: str = Field(default="Reguler", max_length=24)
    discount_pct: int = Field(default=0, ge=0, le=90)


class MemberTopup(BaseModel):
    amount: int = Field(ge=1000, le=100_000_000)
    keterangan: str | None = Field(default="Top-up saldo", max_length=255)


@router.get("/members")
async def list_members(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(Member).order_by(Member.nama))).all()
    return {"members": [_row_dict(r) for r in rows]}


@router.post("/members", status_code=status.HTTP_201_CREATED)
async def create_member(payload: MemberCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    m = Member(
        kode=f"MBR-{secrets.token_hex(3).upper()}",
        nama=payload.nama.strip(),
        hp=payload.hp,
        email=payload.email,
        tier=payload.tier,
        discount_pct=payload.discount_pct,
    )
    db.add(m)
    await db.commit()
    return {"member": _row_dict(m)}


@router.post("/members/{member_id}/topup")
async def topup_member(
    member_id: int, payload: MemberTopup, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict:
    m = await db.get(Member, member_id)
    if m is None:
        raise AppError(404, "not_found", "Member tidak ditemukan.")
    m.saldo += payload.amount
    db.add(MemberMutasi(
        member_id=m.id, jenis="topup", jumlah=payload.amount, saldo_akhir=m.saldo,
        keterangan=payload.keterangan, created_by=user.username,
    ))
    await audit_service.record_audit(db, actor=user.username, action="member_topup", target=m.nama, detail=f"Rp{payload.amount:,}")
    await db.commit()
    return {"member": _row_dict(m)}


@router.get("/members/{member_id}/mutasi")
async def member_mutasi(member_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(MemberMutasi).where(MemberMutasi.member_id == member_id).order_by(MemberMutasi.created_at.desc()).limit(100))).all()
    return {"mutasi": [_row_dict(r) for r in rows]}


# ---------- Vouchers ----------
class VoucherCreate(BaseModel):
    kode: str = Field(min_length=2, max_length=32)
    nama: str = Field(min_length=1, max_length=128)
    jenis: str = Field(default="persen")
    nilai: int = Field(ge=1)
    kuota: int | None = Field(default=None, ge=1)
    min_transaksi: int = Field(default=0, ge=0)
    expires_days: int | None = Field(default=None, ge=1)


@router.get("/vouchers")
async def list_vouchers(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(Voucher).order_by(Voucher.id.desc()))).all()
    return {"vouchers": [_row_dict(r) for r in rows]}


@router.post("/vouchers", status_code=status.HTTP_201_CREATED)
async def create_voucher(payload: VoucherCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    v = Voucher(
        kode=payload.kode.strip().upper(),
        nama=payload.nama.strip(),
        jenis=payload.jenis,
        nilai=payload.nilai,
        kuota=payload.kuota,
        min_transaksi=payload.min_transaksi,
        expires_at=(utcnow() + timedelta(days=payload.expires_days)) if payload.expires_days else None,
    )
    db.add(v)
    await db.commit()
    return {"voucher": _row_dict(v)}


@router.delete("/vouchers/{voucher_id}", status_code=204)
async def delete_voucher(voucher_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> None:
    v = await db.get(Voucher, voucher_id)
    if v:
        await db.delete(v)
        await db.commit()


# ---------- Accessories ----------
class AccessoryCreate(BaseModel):
    nama: str = Field(min_length=1, max_length=64)
    harga: int = Field(ge=0)
    stok: int | None = Field(default=None, ge=0)


@router.get("/accessories")
async def list_accessories(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(Accessory).where(Accessory.is_active.is_(True)).order_by(Accessory.nama))).all()
    return {"accessories": [_row_dict(r) for r in rows]}


@router.post("/accessories", status_code=201)
async def create_accessory(payload: AccessoryCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    a = Accessory(nama=payload.nama.strip(), harga=payload.harga, stok=payload.stok)
    db.add(a)
    await db.commit()
    return {"accessory": _row_dict(a)}


# ---------- Bookings & Lounge Queue ----------
class BookingCreate(BaseModel):
    pc_id: int | None = None
    customer_name: str = Field(min_length=1, max_length=128)
    customer_hp: str | None = Field(default=None, max_length=32)
    device_type: str = Field(default="ps", max_length=8)
    start_at: datetime | None = None
    duration_minutes: int = Field(default=60, ge=15, le=720)
    dp_amount: int = Field(default=0, ge=0)
    note: str | None = Field(default=None, max_length=255)


@router.get("/bookings")
async def list_bookings(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(Booking).order_by(Booking.start_at.desc()).limit(100))).all()
    return {"bookings": [_row_dict(r) for r in rows]}


@router.post("/bookings", status_code=201)
async def create_booking(payload: BookingCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    b = Booking(
        kode=f"BK-{secrets.token_hex(3).upper()}",
        pc_id=payload.pc_id,
        customer_name=payload.customer_name.strip(),
        customer_hp=payload.customer_hp,
        device_type=payload.device_type,
        start_at=(payload.start_at.replace(tzinfo=None) if payload.start_at else utcnow() + timedelta(minutes=30)),
        duration_minutes=payload.duration_minutes,
        dp_amount=payload.dp_amount,
        status="konfirmasi",
        note=payload.note,
    )
    db.add(b)
    await db.commit()
    return {"booking": _row_dict(b)}


@router.post("/bookings/{booking_id}/status")
async def update_booking_status(
    booking_id: int, status_val: str = Query(..., alias="status"), user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict:
    b = await db.get(Booking, booking_id)
    if b is None:
        raise AppError(404, "not_found", "Booking tidak ditemukan.")
    b.status = status_val
    await db.commit()
    return {"booking": _row_dict(b)}


class QueueCreate(BaseModel):
    customer_name: str = Field(min_length=1, max_length=128)
    customer_hp: str | None = Field(default=None, max_length=32)
    device_type: str = Field(default="ps", max_length=8)


@router.get("/queue")
async def list_queue(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(LoungeQueue).where(LoungeQueue.status.in_(["antre", "ditahan"])).order_by(LoungeQueue.created_at))).all()
    return {"queue": [_row_dict(r) for r in rows]}


@router.post("/queue", status_code=201)
async def add_queue(payload: QueueCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    q = LoungeQueue(customer_name=payload.customer_name.strip(), customer_hp=payload.customer_hp, device_type=payload.device_type)
    db.add(q)
    await db.commit()
    return {"item": _row_dict(q)}


@router.post("/queue/{queue_id}/hold")
async def hold_queue(queue_id: int, pc_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    q = await db.get(LoungeQueue, queue_id)
    if q is None:
        raise AppError(404, "not_found", "Antrean tidak ditemukan.")
    q.held_pc_id = pc_id
    q.hold_until = utcnow() + timedelta(minutes=5)
    q.status = "ditahan"
    await db.commit()
    return {"item": _row_dict(q)}


@router.post("/queue/{queue_id}/done")
async def done_queue(queue_id: int, status_val: str = "masuk", user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    q = await db.get(LoungeQueue, queue_id)
    if q is None:
        raise AppError(404, "not_found", "Antrean tidak ditemukan.")
    q.status = status_val
    await db.commit()
    return {"item": _row_dict(q)}


# ---------- Playbox (Take-home PS rental) ----------
class PlayboxUnitCreate(BaseModel):
    kode: str = Field(min_length=1, max_length=32)
    nama: str = Field(min_length=1, max_length=128)
    kelengkapan: str | None = None
    tarif_jam: int = Field(default=15000, ge=0)
    tarif_hari: int = Field(default=120000, ge=0)
    tarif_minggu: int = Field(default=700000, ge=0)


class PlayboxRentRequest(BaseModel):
    playbox_id: int
    penyewa_nama: str = Field(min_length=1, max_length=128)
    penyewa_hp: str = Field(min_length=4, max_length=32)
    penyewa_alamat: str | None = None
    penyewa_maps: str | None = None
    ktp_note: str | None = None
    jaminan: str | None = None
    deposit: int = Field(default=0, ge=0)
    durasi_jam: int = Field(default=24, ge=1, le=720)
    total_biaya: int = Field(ge=0)
    pay_method: str = "tunai"
    checklist_json: str | None = None
    catatan: str | None = None


@router.get("/playbox")
async def list_playbox(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    units = (await db.scalars(select(PlayboxUnit).order_by(PlayboxUnit.kode))).all()
    rentals = (await db.scalars(select(PlayboxRental).order_by(PlayboxRental.started_at.desc()).limit(100))).all()
    return {"units": [_row_dict(u) for u in units], "rentals": [_row_dict(r) for r in rentals]}


@router.post("/playbox/units", status_code=201)
async def create_playbox_unit(payload: PlayboxUnitCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    u = PlayboxUnit(**payload.model_dump())
    db.add(u)
    await db.commit()
    return {"unit": _row_dict(u)}


@router.post("/playbox/rentals", status_code=201)
async def rent_playbox(payload: PlayboxRentRequest, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    unit = await db.get(PlayboxUnit, payload.playbox_id)
    if unit is None or unit.status != "tersedia":
        raise AppError(409, "playbox_unavailable", "Unit Playbox tidak tersedia.")
    now = utcnow()
    r = PlayboxRental(
        playbox_id=unit.id,
        penyewa_nama=payload.penyewa_nama.strip(),
        penyewa_hp=payload.penyewa_hp.strip(),
        penyewa_alamat=payload.penyewa_alamat,
        penyewa_maps=payload.penyewa_maps,
        ktp_note=payload.ktp_note,
        jaminan=payload.jaminan,
        deposit=payload.deposit,
        total_biaya=payload.total_biaya,
        pay_method=payload.pay_method,
        checklist_json=payload.checklist_json,
        started_at=now,
        due_at=now + timedelta(hours=payload.durasi_jam),
        catatan=payload.catatan,
        cashier=user.username,
    )
    unit.status = "disewa"
    db.add(r)
    await db.commit()
    return {"rental": _row_dict(r)}


@router.post("/playbox/rentals/{rental_id}/return")
async def return_playbox(
    rental_id: int, denda: int = 0, catatan: str | None = None, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict:
    r = await db.get(PlayboxRental, rental_id)
    if r is None or r.status != "berjalan":
        raise AppError(404, "not_found", "Sewa Playbox aktif tidak ditemukan.")
    r.status = "selesai"
    r.returned_at = utcnow()
    r.denda = max(0, denda)
    if catatan:
        r.catatan = catatan
    unit = await db.get(PlayboxUnit, r.playbox_id)
    if unit:
        unit.status = "tersedia"
    await db.commit()
    return {"rental": _row_dict(r)}


# ---------- Tournaments ----------
class TournamentCreate(BaseModel):
    nama: str = Field(min_length=1, max_length=128)
    game: str = Field(min_length=1, max_length=64)
    format: str = Field(default="gugur")
    biaya_daftar: int = Field(default=0, ge=0)
    hadiah: str | None = None
    max_peserta: int = Field(default=16, ge=2, le=128)


class ParticipantCreate(BaseModel):
    nama: str = Field(min_length=1, max_length=128)
    hp: str | None = None
    paid: bool = True


class MatchUpdate(BaseModel):
    score_a: int = 0
    score_b: int = 0
    winner: str | None = None


@router.get("/tournaments")
async def list_tournaments(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(Tournament).order_by(Tournament.id.desc()))).all()
    return {"tournaments": [_row_dict(r) for r in rows]}


@router.post("/tournaments", status_code=201)
async def create_tournament(payload: TournamentCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    slug = f"{payload.nama.lower().replace(' ', '-')[:32]}-{secrets.token_hex(2)}"
    t = Tournament(slug=slug, **payload.model_dump())
    db.add(t)
    await db.commit()
    return {"tournament": _row_dict(t)}


@router.get("/tournaments/{t_id}")
async def get_tournament(t_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    t = await db.get(Tournament, t_id)
    if t is None:
        raise AppError(404, "not_found", "Turnamen tidak ditemukan.")
    parts = (await db.scalars(select(TournamentParticipant).where(TournamentParticipant.tournament_id == t.id))).all()
    matches = (await db.scalars(select(TournamentMatch).where(TournamentMatch.tournament_id == t.id).order_by(TournamentMatch.round_no, TournamentMatch.match_no))).all()
    return {"tournament": _row_dict(t), "participants": [_row_dict(p) for p in parts], "matches": [_row_dict(m) for m in matches]}


@router.post("/tournaments/{t_id}/participants", status_code=201)
async def add_participant(t_id: int, payload: ParticipantCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    p = TournamentParticipant(tournament_id=t_id, nama=payload.nama.strip(), hp=payload.hp, paid=payload.paid)
    db.add(p)
    await db.commit()
    return {"participant": _row_dict(p)}


@router.post("/tournaments/{t_id}/generate-bracket")
async def generate_bracket(t_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    t = await db.get(Tournament, t_id)
    if t is None:
        raise AppError(404, "not_found", "Turnamen tidak ditemukan.")
    parts = (await db.scalars(select(TournamentParticipant).where(TournamentParticipant.tournament_id == t.id))).all()
    if len(parts) < 2:
        raise AppError(409, "not_enough_players", "Minimal 2 peserta untuk membuat bagan.")
    existing = (await db.scalars(select(TournamentMatch).where(TournamentMatch.tournament_id == t.id))).all()
    for m in existing:
        await db.delete(m)
    names = [p.nama for p in parts]
    if len(names) % 2 == 1:
        names.append("BYE")
    for idx in range(0, len(names), 2):
        a, b = names[idx], names[idx + 1]
        winner = a if b == "BYE" else None
        db.add(TournamentMatch(
            tournament_id=t.id, round_no=1, match_no=(idx // 2) + 1,
            player_a=a, player_b=b, winner=winner, status="done" if winner else "pending",
        ))
    t.status = "berjalan"
    await db.commit()
    return {"ok": True}


@router.post("/tournaments/matches/{match_id}")
async def update_match(match_id: int, payload: MatchUpdate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    m = await db.get(TournamentMatch, match_id)
    if m is None:
        raise AppError(404, "not_found", "Match tidak ditemukan.")
    m.score_a = payload.score_a
    m.score_b = payload.score_b
    m.winner = payload.winner
    m.status = "done" if payload.winner else "pending"
    await db.commit()
    return {"match": _row_dict(m)}


# ---------- Employees, Attendance, Kasbon, Payroll ----------
class EmployeeCreate(BaseModel):
    nama: str = Field(min_length=1, max_length=128)
    jabatan: str = Field(default="Kasir", max_length=64)
    hp: str | None = None
    pin_code: str = Field(default="1234", min_length=4, max_length=12)
    gaji_pokok: int = Field(default=0, ge=0)
    potongan_telat_per_menit: int = Field(default=1000, ge=0)
    jadwal_masuk: str = Field(default="09:00", max_length=8)


class AttendanceRequest(BaseModel):
    employee_id: int
    pin_code: str


class KasbonCreate(BaseModel):
    employee_id: int
    jumlah: int = Field(ge=1000)
    cicilan_per_bulan: int = Field(default=0, ge=0)
    keterangan: str | None = None


class PayrollCreate(BaseModel):
    employee_id: int
    periode: str = Field(pattern=r"^\d{4}-\d{2}$")
    bonus: int = Field(default=0, ge=0)


@router.get("/employees")
async def list_employees(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    emps = (await db.scalars(select(Employee).where(Employee.is_active.is_(True)).order_by(Employee.nama))).all()
    att = (await db.scalars(select(Attendance).order_by(Attendance.clock_in.desc()).limit(50))).all()
    kasbons = (await db.scalars(select(Kasbon).order_by(Kasbon.created_at.desc()).limit(50))).all()
    payrolls = (await db.scalars(select(Payroll).order_by(Payroll.paid_at.desc()).limit(50))).all()
    return {
        "employees": [{k: v for k, v in _row_dict(e).items() if k != "pin_code"} for e in emps],
        "attendances": [_row_dict(a) for a in att],
        "kasbons": [_row_dict(k) for k in kasbons],
        "payrolls": [_row_dict(p) for p in payrolls],
    }


@router.post("/employees", status_code=201)
async def create_employee(payload: EmployeeCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    e = Employee(**payload.model_dump())
    db.add(e)
    await db.commit()
    return {"employee": {k: v for k, v in _row_dict(e).items() if k != "pin_code"}}


@router.post("/employees/absen")
async def clock_in_out(payload: AttendanceRequest, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    e = await db.get(Employee, payload.employee_id)
    if e is None or e.pin_code != payload.pin_code:
        raise AppError(403, "invalid_pin", "PIN karyawan salah.")
    now = utcnow()
    open_att = (await db.scalars(select(Attendance).where(Attendance.employee_id == e.id, Attendance.clock_out.is_(None)).limit(1))).first()
    if open_att:
        open_att.clock_out = now
        await db.commit()
        return {"action": "clock_out", "attendance": _row_dict(open_att)}
    att = Attendance(employee_id=e.id, clock_in=now, late_minutes=0)
    db.add(att)
    await db.commit()
    return {"action": "clock_in", "attendance": _row_dict(att)}


@router.post("/employees/kasbon", status_code=201)
async def create_kasbon(payload: KasbonCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    k = Kasbon(
        employee_id=payload.employee_id, jumlah=payload.jumlah, sisa=payload.jumlah,
        cicilan_per_bulan=payload.cicilan_per_bulan or payload.jumlah, keterangan=payload.keterangan,
    )
    db.add(k)
    await db.commit()
    return {"kasbon": _row_dict(k)}


@router.post("/employees/payroll", status_code=201)
async def run_payroll(payload: PayrollCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    e = await db.get(Employee, payload.employee_id)
    if e is None:
        raise AppError(404, "not_found", "Karyawan tidak ditemukan.")
    active_kasbon = (await db.scalars(select(Kasbon).where(Kasbon.employee_id == e.id, Kasbon.status == "aktif"))).all()
    pot_kasbon = 0
    for kb in active_kasbon:
        deduct = min(kb.sisa, kb.cicilan_per_bulan or kb.sisa)
        kb.sisa -= deduct
        pot_kasbon += deduct
        if kb.sisa <= 0:
            kb.status = "lunas"
    total = max(0, e.gaji_pokok + payload.bonus - pot_kasbon)
    p = Payroll(
        employee_id=e.id, periode=payload.periode, gaji_pokok=e.gaji_pokok,
        bonus=payload.bonus, potongan_telat=0, potongan_kasbon=pot_kasbon, total_diterima=total,
    )
    db.add(p)
    await db.commit()
    return {"payroll": _row_dict(p)}


# ---------- Assets, Maintenance & Partners ----------
class AssetCreate(BaseModel):
    nama: str = Field(min_length=1, max_length=128)
    kategori: str = "Konsol"
    nilai_beli: int = Field(ge=0)
    tanggal_beli: str | None = None
    pc_id: int | None = None


class MaintenanceCreate(BaseModel):
    pc_id: int | None = None
    judul: str = Field(min_length=1, max_length=128)
    deskripsi: str | None = None
    biaya: int = Field(default=0, ge=0)


class PartnerCreate(BaseModel):
    nama: str = Field(min_length=1, max_length=128)
    hp: str | None = None
    modal: int = Field(ge=0)
    porsi_persen: int = Field(ge=1, le=100)


@router.get("/assets")
async def list_assets(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    assets = (await db.scalars(select(Asset).order_by(Asset.id.desc()))).all()
    maint = (await db.scalars(select(MaintenanceLog).order_by(MaintenanceLog.created_at.desc()).limit(50))).all()
    partners = (await db.scalars(select(Partner).order_by(Partner.id))).all()
    return {
        "assets": [_row_dict(a) for a in assets],
        "maintenance": [_row_dict(m) for m in maint],
        "partners": [_row_dict(p) for p in partners],
    }


@router.post("/assets", status_code=201)
async def create_asset(payload: AssetCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    a = Asset(**payload.model_dump())
    db.add(a)
    await db.commit()
    return {"asset": _row_dict(a)}


@router.post("/maintenance", status_code=201)
async def create_maintenance(payload: MaintenanceCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    m = MaintenanceLog(**payload.model_dump(), created_by=user.username)
    db.add(m)
    await db.commit()
    return {"maintenance": _row_dict(m)}


@router.post("/maintenance/{m_id}/resolve")
async def resolve_maintenance(m_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    m = await db.get(MaintenanceLog, m_id)
    if m is None:
        raise AppError(404, "not_found", "Log maintenance tidak ditemukan.")
    m.status = "selesai"
    m.resolved_at = utcnow()
    await db.commit()
    return {"maintenance": _row_dict(m)}


@router.post("/partners", status_code=201)
async def create_partner(payload: PartnerCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    p = Partner(**payload.model_dump())
    db.add(p)
    await db.commit()
    return {"partner": _row_dict(p)}


# ---------- PC Games & TV Ad Slides ----------
class GameCreate(BaseModel):
    nama: str = Field(min_length=1, max_length=128)
    kategori: str | None = None
    exe_path: str | None = None


class AdSlideCreate(BaseModel):
    title: str = Field(min_length=1, max_length=128)
    image_url: str = Field(min_length=1)
    duration_sec: int = Field(default=8, ge=3, le=60)
    expires_days: int | None = Field(default=None, ge=1)


@router.get("/games")
async def list_games(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(PCGame).order_by(PCGame.nama))).all()
    return {"games": [_row_dict(r) for r in rows]}


@router.post("/games", status_code=201)
async def create_game(payload: GameCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    g = PCGame(**payload.model_dump())
    db.add(g)
    await db.commit()
    return {"game": _row_dict(g)}


@router.get("/ads")
async def list_ads(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    rows = (await db.scalars(select(TVAdSlide).order_by(TVAdSlide.sort_order, TVAdSlide.id))).all()
    return {"ads": [_row_dict(r) for r in rows]}


@router.post("/ads", status_code=201)
async def create_ad(payload: AdSlideCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    ad = TVAdSlide(
        title=payload.title.strip(),
        image_url=payload.image_url.strip(),
        duration_sec=payload.duration_sec,
        starts_at=utcnow(),
        expires_at=(utcnow() + timedelta(days=payload.expires_days)) if payload.expires_days else None,
    )
    db.add(ad)
    await db.commit()
    return {"ad": _row_dict(ad)}


@router.delete("/ads/{ad_id}", status_code=204)
async def delete_ad(ad_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> None:
    ad = await db.get(TVAdSlide, ad_id)
    if ad:
        await db.delete(ad)
        await db.commit()
