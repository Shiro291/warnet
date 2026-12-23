"""Async SQLAlchemy engine and session factory for SQLite.

SQLite tuning per connection: WAL journal (readers never block the writer),
busy_timeout 15 s (retry on "database is locked"), foreign keys enforced.
"""
from __future__ import annotations

import logging
import secrets
from collections.abc import AsyncIterator
from typing import Any

from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import AsyncAdaptedQueuePool

from .config import settings
from .models import DEFAULT_TIERS, Base, Pricing, User
from .security import hash_password

log = logging.getLogger("warnet.db")


def create_db(url: str) -> tuple[Any, async_sessionmaker[AsyncSession]]:
    """Create the engine and the session factory for the given database URL."""
    engine = create_async_engine(
        url,
        connect_args={"check_same_thread": False, "timeout": 15},
        poolclass=AsyncAdaptedQueuePool,
        pool_size=5,
        max_overflow=5,
        pool_pre_ping=True,
    )

    @event.listens_for(engine.sync_engine, "connect")
    def _set_sqlite_pragma(dbapi_connection, _record) -> None:
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA busy_timeout=15000")
            cursor.execute("PRAGMA synchronous=NORMAL")
        finally:
            cursor.close()

    return engine, async_sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)


engine, SessionLocal = create_db(settings.database_url)


async def get_db() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency: one session per request, always closed afterwards."""
    async with SessionLocal() as db:
        try:
            yield db
        except Exception:
            await db.rollback()
            raise


async def init_db() -> str | None:
    """Create tables and seed the first admin account and the example pricing tiers.

    Returns the generated admin password when the admin account was just
    created (so the caller can show it once), otherwise None.
    """
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        # Lightweight migration for databases created before these columns existed:
        # SQLite has no IF NOT EXISTS for columns.
        from sqlalchemy import inspect as sa_inspect, text

        def _add_missing_columns(sync_conn) -> None:
            inspector = sa_inspect(sync_conn)
            tables = set(inspector.get_table_names())

            def _ensure(table: str, col: str, ddl: str) -> None:
                if table not in tables:
                    return
                existing = {c["name"] for c in inspector.get_columns(table)}
                if col not in existing:
                    sync_conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}"))

            _ensure("users", "pin_hash", "VARCHAR(255)")
            _ensure("users", "whatsapp", "VARCHAR(32)")
            _ensure("users", "owner_id", "INTEGER")
            _ensure("users", "branch_id", "INTEGER")
            _ensure("users", "member_id", "INTEGER")
            _ensure("users", "brand_name", "VARCHAR(128)")
            _ensure("users", "brand_logo_url", "TEXT")
            _ensure("pcs", "branch_id", "INTEGER")
            _ensure("pcs", "device_type", "VARCHAR(8) NOT NULL DEFAULT 'pc'")
            _ensure("pcs", "tv_token", "VARCHAR(64)")
            _ensure("pcs", "plug_url", "VARCHAR(255)")
            _ensure("pcs", "cleaning_until", "DATETIME")
            _ensure("pcs", "catatan", "VARCHAR(255)")
            _ensure("pcs", "hdmi_ports", "TEXT")
            _ensure("pcs", "active_hdmi", "VARCHAR(64)")
            _ensure("pcs", "mac_address", "VARCHAR(32)")
            _ensure("pcs", "kategori", "VARCHAR(32)")

            _ensure("sessions", "is_open_billing", "BOOLEAN NOT NULL DEFAULT 0")
            _ensure("sessions", "paused_at", "DATETIME")
            _ensure("sessions", "paused_total_seconds", "INTEGER NOT NULL DEFAULT 0")
            _ensure("sessions", "bonus_seconds", "INTEGER NOT NULL DEFAULT 0")
            _ensure("sessions", "member_id", "INTEGER")
            _ensure("sessions", "discount_amount", "INTEGER NOT NULL DEFAULT 0")
            _ensure("sessions", "discount_reason", "VARCHAR(255)")
            _ensure("sessions", "voucher_code", "VARCHAR(64)")
            _ensure("sessions", "hdmi_label", "VARCHAR(64)")

            _ensure("transactions", "shift_id", "INTEGER")
            _ensure("transactions", "pay_method", "VARCHAR(16) NOT NULL DEFAULT 'tunai'")
            _ensure("transactions", "discount_amount", "INTEGER NOT NULL DEFAULT 0")
            _ensure("transactions", "voucher_code", "VARCHAR(64)")
            _ensure("transactions", "member_id", "INTEGER")
            _ensure("transactions", "split_tunai", "INTEGER NOT NULL DEFAULT 0")
            _ensure("transactions", "split_qris", "INTEGER NOT NULL DEFAULT 0")
            _ensure("transactions", "split_transfer", "INTEGER NOT NULL DEFAULT 0")
            _ensure("transactions", "split_saldo", "INTEGER NOT NULL DEFAULT 0")
            _ensure("transactions", "is_void", "BOOLEAN NOT NULL DEFAULT 0")
            _ensure("transactions", "void_reason", "VARCHAR(255)")
            _ensure("transactions", "category", "VARCHAR(24) NOT NULL DEFAULT 'rental'")

            _ensure("shifts", "handover_to", "VARCHAR(64)")
            _ensure("shifts", "handover_at", "DATETIME")
            _ensure("shifts", "handover_note", "VARCHAR(255)")

            _ensure("products", "hpp", "INTEGER NOT NULL DEFAULT 0")
            _ensure("products", "barcode", "VARCHAR(64)")
            _ensure("products", "bundling_qty", "INTEGER")
            _ensure("products", "bundling_price", "INTEGER")

        await conn.run_sync(_add_missing_columns)

    async with SessionLocal() as db:
        if (await db.scalars(select(Pricing).limit(1))).first() is None:
            for order, (name, price) in enumerate(DEFAULT_TIERS):
                db.add(Pricing(tier_name=name, price_per_hour=price, sort_order=order))

        # Seed master developer account if missing (separate from admin/owner)
        dev = (
            await db.scalars(select(User).where(User.username == settings.dev_username).limit(1))
        ).first()
        if dev is None:
            dev_pw = settings.dev_password
            if dev_pw is None:
                dev_pw = secrets.token_urlsafe(16)
                dev_pw_file = settings.data_dir / "initial-dev-password.txt"
                try:
                    settings.data_dir.mkdir(parents=True, exist_ok=True)
                    dev_pw_file.write_text(
                        f"Developer account '{settings.dev_username}' created on first start.\n"
                        f"Password: {dev_pw}\n"
                        "This file deletes itself after the first developer sign-in.\n",
                        encoding="utf-8",
                    )
                except OSError:
                    pass
            db.add(
                User(
                    username=settings.dev_username,
                    password_hash=hash_password(dev_pw),
                    full_name="Developer",
                    role="developer",
                )
            )

        # Ensure default branch exists
        from .models import Branch
        if (await db.scalars(select(Branch).limit(1))).first() is None:
            db.add(Branch(kode="PUSAT", nama="Cabang Pusat", is_active=True))

        admin = (
            await db.scalars(select(User).where(User.username == settings.admin_username).limit(1))
        ).first()
        if admin is not None:
            await db.commit()
            return None

        generated: str | None = None
        password = settings.admin_password
        if password is None:
            generated = password = secrets.token_urlsafe(16)
        db.add(
            User(
                username=settings.admin_username,
                password_hash=hash_password(password),
                role="admin",
            )
        )
        await db.commit()
        return generated
