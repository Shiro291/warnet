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
            if "pcs" not in inspector.get_table_names():
                return
            existing = {c["name"] for c in inspector.get_columns("pcs")}
            if "device_type" not in existing:
                sync_conn.execute(text("ALTER TABLE pcs ADD COLUMN device_type VARCHAR(8) NOT NULL DEFAULT 'pc'"))
            if "tv_token" not in existing:
                sync_conn.execute(text("ALTER TABLE pcs ADD COLUMN tv_token VARCHAR(64)"))
            if "plug_url" not in existing:
                sync_conn.execute(text("ALTER TABLE pcs ADD COLUMN plug_url VARCHAR(255)"))
            # shifts / POS (v2): ledger rows learn which shift they belong to and how they were paid
            if "transactions" in inspector.get_table_names():
                tx_cols = {c["name"] for c in inspector.get_columns("transactions")}
                if "shift_id" not in tx_cols:
                    sync_conn.execute(text("ALTER TABLE transactions ADD COLUMN shift_id INTEGER"))
                if "pay_method" not in tx_cols:
                    sync_conn.execute(text("ALTER TABLE transactions ADD COLUMN pay_method VARCHAR(8) NOT NULL DEFAULT 'tunai'"))

        await conn.run_sync(_add_missing_columns)

    async with SessionLocal() as db:
        if (await db.scalars(select(Pricing).limit(1))).first() is None:
            for order, (name, price) in enumerate(DEFAULT_TIERS):
                db.add(Pricing(tier_name=name, price_per_hour=price, sort_order=order))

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
