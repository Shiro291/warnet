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
    role: Mapped[str] = mapped_column(String(16), default="admin", nullable=False)  # admin | cashier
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
    sold_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, nullable=False, index=True)
    cashier: Mapped[str | None] = mapped_column(String(64))
    note: Mapped[str | None] = mapped_column(String(255))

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
