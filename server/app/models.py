"""SQLAlchemy models (the SQLite schema).

All datetimes are stored as naive UTC. ``iso()`` in serializers.py turns them
into ``...Z`` strings for the API.

Tables requested by the specification: users, pcs, pricing, transactions.
Added because the features need them: sessions (a running/prepaid time block, so
"time left" and "add time" have a home) and pc_events (connection/command audit
trail for troubleshooting).
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

# PC status values
STATUS_OFFLINE = "offline"      # no heartbeat recently
STATUS_AVAILABLE = "available"  # online, locked, no session -> can be sold
STATUS_IN_USE = "in_use"        # online with an active session

# Unit device types: "pc" units run the agent (lock screen); "ps"/"tv" units are
# PlayStation/TV seats sold by time without an agent — the cashier gets an alarm
# when the time is up (there is no remote lock for a console).
DEVICE_TYPE_PC = "pc"
DEVICE_TYPE_PS = "ps"
DEVICE_TYPE_TV = "tv"
DEVICE_TYPES = (DEVICE_TYPE_PC, DEVICE_TYPE_PS, DEVICE_TYPE_TV)

# Session lifecycle
SESSION_ACTIVE = "active"
SESSION_ENDED = "ended"

# Shift (tutup kas) lifecycle
SHIFT_OPEN = "buka"
SHIFT_CLOSED = "tutup"

# Payment methods: only tunai enters the drawer (kas laci); QRIS/transfer/saldo/saved_minutes do not.
PAY_TUNAI = "tunai"
PAY_QRIS = "qris"
PAY_TRANSFER = "transfer"
PAY_SALDO = "saldo"
PAY_SAVED_MINUTES = "saved_minutes"
PAY_METHODS = (PAY_TUNAI, PAY_QRIS, PAY_TRANSFER, PAY_SALDO, PAY_SAVED_MINUTES)

# Role hierarchy
ROLE_DEVELOPER = "developer"
ROLE_OWNER = "owner"
ROLE_ADMIN = "admin"  # legacy alias equivalent to owner
ROLE_SUPERVISOR = "supervisor"
ROLE_CASHIER = "cashier"
ROLE_TEKNISI = "teknisi"
ROLE_MEMBER = "member"
OWNER_ROLES = (ROLE_DEVELOPER, ROLE_OWNER, ROLE_ADMIN)
STAFF_ROLES = (ROLE_DEVELOPER, ROLE_OWNER, ROLE_ADMIN, ROLE_SUPERVISOR, ROLE_CASHIER, ROLE_TEKNISI)

# Pengeluaran (expenses) — same categories the Delta Billing HuB cash-closing uses.
EXPENSE_CATEGORIES = ("fnb", "operasional", "sparepart", "utilitas", "gaji", "lainnya")
EXPENSE_LABELS = {
    "fnb": "F&B / Dapur",
    "operasional": "Operasional",
    "sparepart": "Sparepart & Perbaikan",
    "utilitas": "Listrik, Air & Internet",
    "gaji": "Gaji & Bonus",
    "lainnya": "Lainnya",
}
EXPENSE_LACI = "laci"
EXPENSE_REKENING = "rekening"
EXPENSE_SOURCES = (EXPENSE_LACI, EXPENSE_REKENING)

# Pricing tiers
DEFAULT_TIERS = (
    ("Standard", 5000),
    ("VIP", 10000),
)


def utcnow() -> datetime:
    """Current UTC time as a naive datetime (the format stored in SQLite)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class Base(DeclarativeBase):
    def to_dict(self) -> dict[str, Any]:
        return {c.name: getattr(self, c.name) for c in self.__table__.columns}


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=utcnow, onupdate=utcnow, nullable=False
    )


class User(TimestampMixin, Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    full_name: Mapped[str | None] = mapped_column(String(128))
    role: Mapped[str] = mapped_column(String(16), default="admin", nullable=False)  # developer | owner | admin | supervisor | cashier | teknisi | member
    pin_hash: Mapped[str | None] = mapped_column(String(255))
    whatsapp: Mapped[str | None] = mapped_column(String(32), index=True)
    owner_id: Mapped[int | None] = mapped_column(Integer, index=True)
    branch_id: Mapped[int | None] = mapped_column(Integer, index=True)
    member_id: Mapped[int | None] = mapped_column(Integer, index=True)
    brand_name: Mapped[str | None] = mapped_column(String(128))
    brand_logo_url: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime)

    def __repr__(self) -> str:  # pragma: no cover
        return f"<User {self.username} ({self.role})>"


class Pricing(Base):
    """Hourly rates that the admin configures (e.g. VIP = 10000, Standard = 5000)."""

    __tablename__ = "pricing"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    tier_name: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    price_per_hour: Mapped[int] = mapped_column(Integer, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    note: Mapped[str | None] = mapped_column(String(255))
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=utcnow, onupdate=utcnow, nullable=False
    )

    def __repr__(self) -> str:  # pragma: no cover
        return f"<Pricing {self.tier_name}={self.price_per_hour}/h>"


class Session(TimestampMixin, Base):
    """One prepaid time block on one PC. ``expires_at`` is extended by "add time"."""

    __tablename__ = "sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    pc_id: Mapped[int] = mapped_column(
        ForeignKey("pcs.id", ondelete="CASCADE"), nullable=False, index=True
    )
    tier_id: Mapped[int | None] = mapped_column(ForeignKey("pricing.id", ondelete="SET NULL"), index=True)
    tier_name: Mapped[str | None] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(16), default=SESSION_ACTIVE, nullable=False, index=True)
    started_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime)
    end_reason: Mapped[str | None] = mapped_column(String(32))
    minutes_purchased: Mapped[int] = mapped_column(Integer, nullable=False)
    minutes_added: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_paid: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    cashier: Mapped[str | None] = mapped_column(String(64))
    is_open_billing: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    paused_at: Mapped[datetime | None] = mapped_column(DateTime)
    paused_total_seconds: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    bonus_seconds: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    member_id: Mapped[int | None] = mapped_column(Integer, index=True)
    discount_amount: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    discount_reason: Mapped[str | None] = mapped_column(String(255))
    voucher_code: Mapped[str | None] = mapped_column(String(64))
    hdmi_label: Mapped[str | None] = mapped_column(String(64))

    pc: Mapped["PC"] = relationship(back_populates="sessions", foreign_keys="Session.pc_id", lazy="raise")


class Transaction(Base):
    """Ledger row for one payment. Created automatically on every sale / add time."""

    __tablename__ = "transactions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    pc_id: Mapped[int] = mapped_column(ForeignKey("pcs.id"), nullable=False, index=True)
    pc_name: Mapped[str] = mapped_column(String(64), nullable=False)  # name at the time of the sale
    session_id: Mapped[int | None] = mapped_column(
        ForeignKey("sessions.id", ondelete="SET NULL"), index=True
    )
    kind: Mapped[str] = mapped_column(String(16), default="sale", nullable=False)  # sale | add_time | free
    tier: Mapped[str] = mapped_column(String(64), nullable=False)
    price_per_hour: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    start_time: Mapped[datetime | None] = mapped_column(DateTime)  # period covered by this payment
    end_time: Mapped[datetime | None] = mapped_column(DateTime)
    duration_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    amount_paid: Mapped[int] = mapped_column(Integer, nullable=False)
    pay_method: Mapped[str] = mapped_column(String(8), default=PAY_TUNAI, nullable=False)
    """tunai = money in the drawer (kas laci); qris = paid to the owner's account."""
    shift_id: Mapped[int | None] = mapped_column(
        ForeignKey("shifts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    """Shift that was open when the sale happened — the tutup kas report keys off it."""
    sold_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)
    cashier: Mapped[str | None] = mapped_column(String(64))
    note: Mapped[str | None] = mapped_column(String(255))
    discount_amount: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    voucher_code: Mapped[str | None] = mapped_column(String(64))
    member_id: Mapped[int | None] = mapped_column(Integer, index=True)
    split_tunai: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    split_qris: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    split_transfer: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    split_saldo: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    is_void: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    void_reason: Mapped[str | None] = mapped_column(String(255))
    category: Mapped[str] = mapped_column(String(24), default="rental", nullable=False)

    def __repr__(self) -> str:  # pragma: no cover
        return f"<Transaction #{self.id} {self.pc_name} {self.amount_paid}>"


class PC(TimestampMixin, Base):
    __tablename__ = "pcs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    identity: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    """Key the agent authenticates with (PC_NAME setting or the Windows computer name)."""
    name: Mapped[str] = mapped_column(String(64), nullable=False, index=True)  # display name, e.g. "PC 01"
    device_type: Mapped[str] = mapped_column(String(8), default=DEVICE_TYPE_PC, nullable=False)
    """pc = runs the lock-screen agent; ps / tv = console or TV seat, no agent (cashier alarm on expiry)."""
    token: Mapped[str | None] = mapped_column(String(64), unique=True)
    """Per-PC credential handed out at enrollment (pcs.agent.token)."""
    tv_token: Mapped[str | None] = mapped_column(String(64), unique=True, index=True)
    """Credential of the TV kiosk page (/tv/{token}) — handed out once via pairing."""
    plug_url: Mapped[str | None] = mapped_column(String(255))
    """Smart plug base URL (Sonoff/Tasmota, e.g. http://192.168.1.50): relay cuts the
    unit's power when the paid time is up and restores it when a session starts."""
    status: Mapped[str] = mapped_column(String(16), default=STATUS_OFFLINE, nullable=False, index=True)
    current_session_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("sessions.id", use_alter=True, name="fk_pcs_current_session_id"),
        nullable=True,
    )
    default_tier_id: Mapped[int | None] = mapped_column(ForeignKey("pricing.id", ondelete="SET NULL"))
    is_hidden: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    first_seen_at: Mapped[datetime | None] = mapped_column(DateTime)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime)
    ip_address: Mapped[str | None] = mapped_column(String(64))
    hostname: Mapped[str | None] = mapped_column(String(255))
    agent_version: Mapped[str | None] = mapped_column(String(32))
    active_window: Mapped[str | None] = mapped_column(String(255))
    """Title of the foreground application, as reported by the agent."""
    active_app: Mapped[str | None] = mapped_column(String(255))
    agent_locked: Mapped[bool | None] = mapped_column(Boolean)
    """Lock state the agent last reported (None = never reported)."""
    cleaning_until: Mapped[datetime | None] = mapped_column(DateTime)
    catatan: Mapped[str | None] = mapped_column(String(255))
    hdmi_ports: Mapped[str | None] = mapped_column(Text)  # JSON list of {port, name, console_type}
    active_hdmi: Mapped[str | None] = mapped_column(String(64))
    mac_address: Mapped[str | None] = mapped_column(String(32))
    kategori: Mapped[str | None] = mapped_column(String(32))
    branch_id: Mapped[int | None] = mapped_column(Integer, index=True)

    current_session: Mapped["Session | None"] = relationship(
        foreign_keys=[current_session_id], post_update=True, lazy="raise"
    )
    sessions: Mapped[list["Session"]] = relationship(
        back_populates="pc",
        foreign_keys="Session.pc_id",
        cascade="all, delete-orphan",
        lazy="raise",
    )

    def __repr__(self) -> str:  # pragma: no cover
        return f"<PC {self.name} [{self.status}]>"


class TVPairing(Base):
    """One pending "pair this TV" request, created by the TV kiosk page itself.

    Flow: the TV POSTs /api/tv/pairing and gets a 6-digit code -> it shows the
    code on screen and polls /api/tv/pairing/cek every 3 s.  The cashier types
    the code in the dashboard and picks the unit.  The next poll hands the TV
    its token and the row is deleted — the code works exactly once.
    """

    __tablename__ = "tv_pairings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kode: Mapped[str] = mapped_column(String(6), unique=True, index=True, nullable=False)
    device_label: Mapped[str | None] = mapped_column(String(128))
    """What the TV called itself (browser/TV model), shown next to the code."""
    approved_pc_id: Mapped[int | None] = mapped_column(ForeignKey("pcs.id", ondelete="CASCADE"))
    """Set by the cashier: the unit this TV belongs to. Null = still waiting."""
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)


class PCEvent(Base):
    """Audit trail of agent connections, disconnects and commands."""

    __tablename__ = "pc_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    pc_id: Mapped[int] = mapped_column(ForeignKey("pcs.id", ondelete="CASCADE"), nullable=False, index=True)
    event_type: Mapped[str] = mapped_column(String(48), nullable=False, index=True)
    detail: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)


class Shift(Base):
    """One cashier drawer: opened with ``kas_awal`` cash, closed with the counted cash.

    ``kas_seharusnya`` = kas_awal + cash rentals + cash F&B - drawer expenses
    (kas laci).  A non-zero ``selisih`` (fisik - seharusnya) requires a ``catatan``,
    and money left in the drawer for the next shift is ``kas_ditinggal`` — the rest
    is the ``setoran`` deposit.  Sales/expenses carry ``shift_id`` so the tutup kas
    report always counts exactly what happened inside the shift, even across
    midnight (the report flags that as "shift lintas hari").
    """

    __tablename__ = "shifts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    opened_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    kas_awal: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    status: Mapped[str] = mapped_column(String(8), default=SHIFT_OPEN, nullable=False, index=True)
    opened_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime)
    kas_fisik: Mapped[int | None] = mapped_column(Integer)
    kas_seharusnya: Mapped[int | None] = mapped_column(Integer)
    selisih: Mapped[int | None] = mapped_column(Integer)
    kas_ditinggal: Mapped[int | None] = mapped_column(Integer)
    setoran: Mapped[int | None] = mapped_column(Integer)
    catatan: Mapped[str | None] = mapped_column(Text)
    closed_by: Mapped[str | None] = mapped_column(String(64))
    handover_to: Mapped[str | None] = mapped_column(String(64))
    handover_at: Mapped[datetime | None] = mapped_column(DateTime)
    handover_note: Mapped[str | None] = mapped_column(String(255))

    def __repr__(self) -> str:  # pragma: no cover
        return f"<Shift #{self.id} {self.status}>"


class Expense(Base):
    """Money out of the drawer/rekening during a shift (pengeluaran).

    ``status`` 'batal' rows stay in the ledger (voided with ``alasan_batal``) and no
    longer count towards kas_seharusnya.
    """

    __tablename__ = "expenses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    shift_id: Mapped[int | None] = mapped_column(ForeignKey("shifts.id", ondelete="SET NULL"), index=True)
    kategori: Mapped[str] = mapped_column(String(16), nullable=False)
    jumlah: Mapped[int] = mapped_column(Integer, nullable=False)
    keterangan: Mapped[str | None] = mapped_column(String(255))
    sumber: Mapped[str] = mapped_column(String(16), default=EXPENSE_LACI, nullable=False)
    status: Mapped[str] = mapped_column(String(8), default="aktif", nullable=False, index=True)
    alasan_batal: Mapped[str | None] = mapped_column(String(255))
    created_by: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)

    def __repr__(self) -> str:  # pragma: no cover
        return f"<Expense #{self.id} {self.kategori} {self.jumlah}>"


class Product(TimestampMixin, Base):
    """Something the cashier sells besides time (minuman, makanan, aksesoris).

    ``stok`` NULL = not stock-tracked (unlimited); otherwise the POS refuses to sell
    more than what is left.
    """

    __tablename__ = "products"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    nama: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    kategori: Mapped[str | None] = mapped_column(String(48))
    harga: Mapped[int] = mapped_column(Integer, nullable=False)
    stok: Mapped[int | None] = mapped_column(Integer)
    hpp: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    barcode: Mapped[str | None] = mapped_column(String(64), index=True)
    bundling_qty: Mapped[int | None] = mapped_column(Integer)
    bundling_price: Mapped[int | None] = mapped_column(Integer)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    def __repr__(self) -> str:  # pragma: no cover
        return f"<Product {self.nama} {self.harga}>"


class PosSale(TimestampMixin, Base):
    """One F&B / item sale at the counter (paid immediately, not added to a seat's bill)."""

    __tablename__ = "pos_sales"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    shift_id: Mapped[int | None] = mapped_column(ForeignKey("shifts.id", ondelete="SET NULL"), index=True)
    pay_method: Mapped[str] = mapped_column(String(8), default=PAY_TUNAI, nullable=False)
    seat: Mapped[str | None] = mapped_column(String(64))
    """Optional label ("PS 03") when the customer charged it to a seat."""
    note: Mapped[str | None] = mapped_column(String(255))
    total: Mapped[int] = mapped_column(Integer, nullable=False)
    cashier: Mapped[str | None] = mapped_column(String(64))
    sold_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)

    items: Mapped[list["PosSaleItem"]] = relationship(
        back_populates="sale", cascade="all, delete-orphan", lazy="raise"
    )


class PosSaleItem(Base):
    """One line of a POS sale; nama/harga are snapshots so old receipts never change."""

    __tablename__ = "pos_sale_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    sale_id: Mapped[int] = mapped_column(
        ForeignKey("pos_sales.id", ondelete="CASCADE"), nullable=False, index=True
    )
    product_id: Mapped[int | None] = mapped_column(ForeignKey("products.id", ondelete="SET NULL"))
    nama: Mapped[str] = mapped_column(String(64), nullable=False)
    harga: Mapped[int] = mapped_column(Integer, nullable=False)
    qty: Mapped[int] = mapped_column(Integer, nullable=False)
    subtotal: Mapped[int] = mapped_column(Integer, nullable=False)

    sale: Mapped["PosSale"] = relationship(back_populates="items", lazy="raise")


# ---------- Extended BillingPS-inspired modules (100% self-hosted) ----------


class Member(TimestampMixin, Base):
    __tablename__ = "members"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kode: Mapped[str] = mapped_column(String(24), unique=True, index=True, nullable=False)
    nama: Mapped[str] = mapped_column(String(128), nullable=False)
    hp: Mapped[str | None] = mapped_column(String(32), index=True)
    email: Mapped[str | None] = mapped_column(String(128))
    saldo: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    poin: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    stamp: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    tier: Mapped[str] = mapped_column(String(24), default="Reguler", nullable=False)
    discount_pct: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    saved_minutes: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    saved_minutes_expires_at: Mapped[datetime | None] = mapped_column(DateTime)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class MemberMutasi(Base):
    __tablename__ = "member_mutasi"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    member_id: Mapped[int] = mapped_column(ForeignKey("members.id", ondelete="CASCADE"), index=True, nullable=False)
    jenis: Mapped[str] = mapped_column(String(24), nullable=False)  # topup | pakai_saldo | simpan_waktu | pakai_waktu | poin | stamp
    jumlah: Mapped[int] = mapped_column(Integer, nullable=False)
    saldo_akhir: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    keterangan: Mapped[str | None] = mapped_column(String(255))
    created_by: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)


class Voucher(TimestampMixin, Base):
    __tablename__ = "vouchers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kode: Mapped[str] = mapped_column(String(32), unique=True, index=True, nullable=False)
    nama: Mapped[str] = mapped_column(String(128), nullable=False)
    jenis: Mapped[str] = mapped_column(String(24), default="persen", nullable=False)  # persen | nominal | gratis_menit
    nilai: Mapped[int] = mapped_column(Integer, nullable=False)
    kuota: Mapped[int | None] = mapped_column(Integer)
    terpakai: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    min_transaksi: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    jam_mulai: Mapped[str | None] = mapped_column(String(8))  # HH:MM
    jam_selesai: Mapped[str | None] = mapped_column(String(8))  # HH:MM
    expires_at: Mapped[datetime | None] = mapped_column(DateTime)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class Accessory(TimestampMixin, Base):
    __tablename__ = "accessories"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    nama: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    harga: Mapped[int] = mapped_column(Integer, nullable=False)
    stok: Mapped[int | None] = mapped_column(Integer)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class SessionAccessory(Base):
    __tablename__ = "session_accessories"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    session_id: Mapped[int] = mapped_column(ForeignKey("sessions.id", ondelete="CASCADE"), index=True, nullable=False)
    accessory_id: Mapped[int | None] = mapped_column(ForeignKey("accessories.id", ondelete="SET NULL"))
    nama: Mapped[str] = mapped_column(String(64), nullable=False)
    harga: Mapped[int] = mapped_column(Integer, nullable=False)
    qty: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    subtotal: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)


class Supplier(TimestampMixin, Base):
    __tablename__ = "suppliers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    nama: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    kontak: Mapped[str | None] = mapped_column(String(64))
    alamat: Mapped[str | None] = mapped_column(String(255))
    catatan: Mapped[str | None] = mapped_column(Text)


class Purchase(Base):
    __tablename__ = "purchases"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    supplier_id: Mapped[int | None] = mapped_column(ForeignKey("suppliers.id", ondelete="SET NULL"), index=True)
    supplier_nama: Mapped[str] = mapped_column(String(128), nullable=False)
    product_id: Mapped[int | None] = mapped_column(ForeignKey("products.id", ondelete="SET NULL"), index=True)
    product_nama: Mapped[str] = mapped_column(String(64), nullable=False)
    qty: Mapped[int] = mapped_column(Integer, nullable=False)
    harga_satuan: Mapped[int] = mapped_column(Integer, nullable=False)
    total: Mapped[int] = mapped_column(Integer, nullable=False)
    nota_no: Mapped[str | None] = mapped_column(String(64))
    sumber_dana: Mapped[str] = mapped_column(String(16), default=EXPENSE_LACI, nullable=False)
    created_by: Mapped[str | None] = mapped_column(String(64))
    purchased_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)


class StockMutation(Base):
    __tablename__ = "stock_mutations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id", ondelete="CASCADE"), index=True, nullable=False)
    jenis: Mapped[str] = mapped_column(String(16), nullable=False)  # masuk | keluar | opname
    qty_delta: Mapped[int] = mapped_column(Integer, nullable=False)
    stok_akhir: Mapped[int] = mapped_column(Integer, nullable=False)
    keterangan: Mapped[str | None] = mapped_column(String(255))
    created_by: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)


class PlayboxUnit(TimestampMixin, Base):
    __tablename__ = "playbox_units"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kode: Mapped[str] = mapped_column(String(32), unique=True, nullable=False)
    nama: Mapped[str] = mapped_column(String(128), nullable=False)
    kelengkapan: Mapped[str | None] = mapped_column(Text)  # JSON or text checklist
    tarif_jam: Mapped[int] = mapped_column(Integer, default=15000, nullable=False)
    tarif_hari: Mapped[int] = mapped_column(Integer, default=120000, nullable=False)
    tarif_minggu: Mapped[int] = mapped_column(Integer, default=700000, nullable=False)
    status: Mapped[str] = mapped_column(String(16), default="tersedia", nullable=False)  # tersedia | disewa | maintenance


class PlayboxRental(TimestampMixin, Base):
    __tablename__ = "playbox_rentals"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    playbox_id: Mapped[int] = mapped_column(ForeignKey("playbox_units.id", ondelete="CASCADE"), index=True, nullable=False)
    penyewa_nama: Mapped[str] = mapped_column(String(128), nullable=False)
    penyewa_hp: Mapped[str] = mapped_column(String(32), nullable=False)
    penyewa_alamat: Mapped[str | None] = mapped_column(Text)
    penyewa_maps: Mapped[str | None] = mapped_column(String(255))
    ktp_note: Mapped[str | None] = mapped_column(String(128))
    jaminan: Mapped[str | None] = mapped_column(String(255))
    deposit: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_biaya: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    denda: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    pay_method: Mapped[str] = mapped_column(String(16), default=PAY_TUNAI, nullable=False)
    checklist_json: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)
    due_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)
    returned_at: Mapped[datetime | None] = mapped_column(DateTime)
    status: Mapped[str] = mapped_column(String(16), default="berjalan", nullable=False, index=True)  # berjalan | selesai | batal
    catatan: Mapped[str | None] = mapped_column(Text)
    cashier: Mapped[str | None] = mapped_column(String(64))


class Booking(TimestampMixin, Base):
    __tablename__ = "bookings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kode: Mapped[str] = mapped_column(String(16), unique=True, index=True, nullable=False)
    pc_id: Mapped[int | None] = mapped_column(ForeignKey("pcs.id", ondelete="SET NULL"), index=True)
    customer_name: Mapped[str] = mapped_column(String(128), nullable=False)
    customer_hp: Mapped[str | None] = mapped_column(String(32))
    device_type: Mapped[str] = mapped_column(String(8), default="ps", nullable=False)
    start_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)
    duration_minutes: Mapped[int] = mapped_column(Integer, default=60, nullable=False)
    dp_amount: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    status: Mapped[str] = mapped_column(String(16), default="menunggu", nullable=False, index=True)  # menunggu | konfirmasi | checkin | selesai | batal
    note: Mapped[str | None] = mapped_column(String(255))


class LoungeQueue(Base):
    __tablename__ = "lounge_queues"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    customer_name: Mapped[str] = mapped_column(String(128), nullable=False)
    customer_hp: Mapped[str | None] = mapped_column(String(32))
    device_type: Mapped[str] = mapped_column(String(8), default="ps", nullable=False)
    held_pc_id: Mapped[int | None] = mapped_column(ForeignKey("pcs.id", ondelete="SET NULL"))
    hold_until: Mapped[datetime | None] = mapped_column(DateTime)
    status: Mapped[str] = mapped_column(String(16), default="antre", nullable=False, index=True)  # antre | ditahan | masuk | batal
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)


class Tournament(TimestampMixin, Base):
    __tablename__ = "tournaments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    slug: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
    nama: Mapped[str] = mapped_column(String(128), nullable=False)
    game: Mapped[str] = mapped_column(String(64), nullable=False)
    format: Mapped[str] = mapped_column(String(24), default="gugur", nullable=False)  # gugur | gugur_ganda | liga | grup
    biaya_daftar: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    hadiah: Mapped[str | None] = mapped_column(String(255))
    max_peserta: Mapped[int] = mapped_column(Integer, default=16, nullable=False)
    status: Mapped[str] = mapped_column(String(16), default="pendaftaran", nullable=False)  # pendaftaran | berjalan | selesai | batal
    starts_at: Mapped[datetime | None] = mapped_column(DateTime)


class TournamentParticipant(Base):
    __tablename__ = "tournament_participants"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    tournament_id: Mapped[int] = mapped_column(ForeignKey("tournaments.id", ondelete="CASCADE"), index=True, nullable=False)
    nama: Mapped[str] = mapped_column(String(128), nullable=False)
    hp: Mapped[str | None] = mapped_column(String(32))
    paid: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    seed: Mapped[int] = mapped_column(Integer, default=0, nullable=False)


class TournamentMatch(Base):
    __tablename__ = "tournament_matches"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    tournament_id: Mapped[int] = mapped_column(ForeignKey("tournaments.id", ondelete="CASCADE"), index=True, nullable=False)
    round_no: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    match_no: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    player_a: Mapped[str | None] = mapped_column(String(128))
    player_b: Mapped[str | None] = mapped_column(String(128))
    score_a: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    score_b: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    winner: Mapped[str | None] = mapped_column(String(128))
    status: Mapped[str] = mapped_column(String(16), default="pending", nullable=False)


class Employee(TimestampMixin, Base):
    __tablename__ = "employees"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    nama: Mapped[str] = mapped_column(String(128), nullable=False)
    jabatan: Mapped[str] = mapped_column(String(64), default="Kasir", nullable=False)
    hp: Mapped[str | None] = mapped_column(String(32))
    pin_code: Mapped[str | None] = mapped_column(String(16))
    gaji_pokok: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    potongan_telat_per_menit: Mapped[int] = mapped_column(Integer, default=1000, nullable=False)
    jadwal_masuk: Mapped[str] = mapped_column(String(8), default="09:00", nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class Attendance(Base):
    __tablename__ = "attendances"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    employee_id: Mapped[int] = mapped_column(ForeignKey("employees.id", ondelete="CASCADE"), index=True, nullable=False)
    clock_in: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)
    clock_out: Mapped[datetime | None] = mapped_column(DateTime)
    late_minutes: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    note: Mapped[str | None] = mapped_column(String(255))


class Kasbon(Base):
    __tablename__ = "kasbons"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    employee_id: Mapped[int] = mapped_column(ForeignKey("employees.id", ondelete="CASCADE"), index=True, nullable=False)
    jumlah: Mapped[int] = mapped_column(Integer, nullable=False)
    sisa: Mapped[int] = mapped_column(Integer, nullable=False)
    cicilan_per_bulan: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    keterangan: Mapped[str | None] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(16), default="aktif", nullable=False)  # aktif | lunas
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)


class Payroll(Base):
    __tablename__ = "payrolls"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    employee_id: Mapped[int] = mapped_column(ForeignKey("employees.id", ondelete="CASCADE"), index=True, nullable=False)
    periode: Mapped[str] = mapped_column(String(7), nullable=False, index=True)  # YYYY-MM
    gaji_pokok: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    bonus: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    potongan_telat: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    potongan_kasbon: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_diterima: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    paid_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)


class Asset(TimestampMixin, Base):
    __tablename__ = "assets"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    nama: Mapped[str] = mapped_column(String(128), nullable=False)
    kategori: Mapped[str] = mapped_column(String(48), default="Konsol", nullable=False)
    nilai_beli: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    tanggal_beli: Mapped[str | None] = mapped_column(String(16))
    pc_id: Mapped[int | None] = mapped_column(ForeignKey("pcs.id", ondelete="SET NULL"))
    kondisi: Mapped[str] = mapped_column(String(24), default="baik", nullable=False)


class MaintenanceLog(Base):
    __tablename__ = "maintenance_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    pc_id: Mapped[int | None] = mapped_column(ForeignKey("pcs.id", ondelete="SET NULL"), index=True)
    judul: Mapped[str] = mapped_column(String(128), nullable=False)
    deskripsi: Mapped[str | None] = mapped_column(Text)
    biaya: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    status: Mapped[str] = mapped_column(String(16), default="proses", nullable=False)  # proses | selesai
    created_by: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime)


class Partner(TimestampMixin, Base):
    __tablename__ = "partners"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    nama: Mapped[str] = mapped_column(String(128), nullable=False)
    hp: Mapped[str | None] = mapped_column(String(32))
    modal: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    porsi_persen: Mapped[int] = mapped_column(Integer, default=0, nullable=False)


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    actor: Mapped[str | None] = mapped_column(String(64), index=True)
    action: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    target: Mapped[str | None] = mapped_column(String(128))
    detail: Mapped[str | None] = mapped_column(Text)
    risk_points: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)


class Notification(Base):
    __tablename__ = "notifications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    category: Mapped[str] = mapped_column(String(32), default="sistem", nullable=False, index=True)
    severity: Mapped[str] = mapped_column(String(16), default="info", nullable=False)  # info | warn | critical
    title: Mapped[str] = mapped_column(String(128), nullable=False)
    body: Mapped[str | None] = mapped_column(Text)
    link_tab: Mapped[str | None] = mapped_column(String(32))
    is_read: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value_json: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)


class PCGame(TimestampMixin, Base):
    __tablename__ = "pc_games"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    nama: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    kategori: Mapped[str | None] = mapped_column(String(48))
    exe_path: Mapped[str | None] = mapped_column(String(255))
    icon_url: Mapped[str | None] = mapped_column(String(255))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class TVAdSlide(TimestampMixin, Base):
    __tablename__ = "tv_ad_slides"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    title: Mapped[str] = mapped_column(String(128), nullable=False)
    image_url: Mapped[str] = mapped_column(Text, nullable=False)
    duration_sec: Mapped[int] = mapped_column(Integer, default=8, nullable=False)
    starts_at: Mapped[datetime | None] = mapped_column(DateTime)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class SelfOrder(Base):
    __tablename__ = "self_orders"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    order_code: Mapped[str] = mapped_column(String(24), unique=True, index=True, nullable=False)
    pc_id: Mapped[int] = mapped_column(ForeignKey("pcs.id", ondelete="CASCADE"), index=True, nullable=False)
    pc_name: Mapped[str] = mapped_column(String(64), nullable=False)
    order_type: Mapped[str] = mapped_column(String(16), nullable=False)  # session | extend | fnb
    tier_id: Mapped[int | None] = mapped_column(Integer)
    minutes: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    items_json: Mapped[str | None] = mapped_column(Text)
    base_amount: Mapped[int] = mapped_column(Integer, nullable=False)
    unique_code: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_amount: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    pay_method: Mapped[str] = mapped_column(String(16), default="qris_unik", nullable=False)  # qris_unik | tunai | saldo
    member_id: Mapped[int | None] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16), default="pending", nullable=False, index=True)  # pending | approved | rejected | expired
    approved_by: Mapped[str | None] = mapped_column(String(64))
    notif_package: Mapped[str | None] = mapped_column(String(128))
    notif_raw: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime)


class Branch(TimestampMixin, Base):
    __tablename__ = "branches"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(Integer, index=True)
    kode: Mapped[str] = mapped_column(String(24), unique=True, index=True, nullable=False)
    nama: Mapped[str] = mapped_column(String(128), nullable=False)
    alamat: Mapped[str | None] = mapped_column(String(255))
    whatsapp: Mapped[str | None] = mapped_column(String(32))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
