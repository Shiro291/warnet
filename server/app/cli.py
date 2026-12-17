"""Command-line administration.

Run from the ``server`` folder:

    python -m app.cli list-users
    python -m app.cli create-user --username cashier1 --role cashier
    python -m app.cli set-password --username admin
    python -m app.cli list-pcs
    python -m app.cli hide-pc --id 3
    python -m app.cli delete-pc --id 3        # only PCs without transactions
"""
from __future__ import annotations

import argparse
import asyncio
import getpass
import sys

from sqlalchemy import func, select

from .database import SessionLocal, init_db
from .errors import AppError
from .formatting import format_money
from .models import Transaction, User, utcnow
from .security import hash_password
from .services import pcs as pc_service
from .services import pricing


def _ask_password() -> str:
    while True:
        password = getpass.getpass("New password (min 6 characters): ")
        if len(password) >= 6:
            return password
        print("Password must have at least 6 characters.")


async def _create_user(args) -> None:
    async with SessionLocal() as db:
        existing = (
            await db.scalars(select(User).where(func.lower(User.username) == args.username.lower()).limit(1))
        ).first()
        if existing:
            raise SystemExit(f"User '{args.username}' already exists.")
        password = args.password or _ask_password()
        user = User(
            username=args.username,
            full_name=args.full_name,
            role=args.role,
            password_hash=hash_password(password),
        )
        db.add(user)
        await db.commit()
        print(f"Created {args.role} user '{user.username}'.")


async def _set_password(args) -> None:
    async with SessionLocal() as db:
        user = (
            await db.scalars(select(User).where(func.lower(User.username) == args.username.lower()).limit(1))
        ).first()
        if user is None:
            raise SystemExit(f"User '{args.username}' does not exist.")
        user.password_hash = hash_password(args.password or _ask_password())
        await db.commit()
        print(f"Password of '{user.username}' updated.")


async def _list_users(_args) -> None:
    async with SessionLocal() as db:
        for user in (await db.scalars(select(User).order_by(User.id))).all():
            state = "active" if user.is_active else "disabled"
            last = user.last_login_at.isoformat(sep=" ") if user.last_login_at else "-"
            print(f"#{user.id:<3} {user.username:<20} {user.role:<8} {state:<9} last login {last}")


async def _list_pcs(_args) -> None:
    async with SessionLocal() as db:
        pcs = await pc_service.list_pcs(db, include_hidden=True)
        now = utcnow()
        if not pcs:
            print("No PCs enrolled yet. Agents enroll automatically on first connection.")
        for pc in pcs:
            session = pc_service.effective_session(pc, now)
            hidden = " [hidden]" if pc.is_hidden else ""
            print(
                f"#{pc.id:<3} {pc.name:<16} identity={pc.identity:<16} status={pc.status:<10}"
                f" last seen {pc_service.iso(pc.last_seen_at) or '-'}{hidden}"
                f"{'  session #' + str(session.id) if session else ''}"
            )
        tiers = await pricing.list_tiers(db, active_only=False)
        sold = (await db.scalars(select(func.coalesce(func.sum(Transaction.amount_paid), 0)))).first()
        for tier in tiers:
            state = "active" if tier.is_active else "disabled"
            print(f"tier {tier.tier_name:<16} {format_money(tier.price_per_hour)}/hour  {state}")
        print(f"Total ledger: {format_money(sold or 0)}")


async def _hide_pc(args) -> None:
    async with SessionLocal() as db:
        pc = await pc_service.load_pc(db, args.id)
        pc.is_hidden = True
        await db.commit()
        print(f"PC '{pc.name}' is now hidden from the grid (history kept).")


async def _delete_pc(args) -> None:
    async with SessionLocal() as db:
        pc = await pc_service.load_pc(db, args.id)
        has_history = (
            await db.scalars(select(Transaction.id).where(Transaction.pc_id == pc.id).limit(1))
        ).first()
        if has_history:
            raise SystemExit(f"PC '{pc.name}' has transactions - hide it instead of deleting.")
        await db.delete(pc)
        await db.commit()
        print(f"PC '{pc.name}' deleted.")


async def _list_tiers(_args) -> None:
    async with SessionLocal() as db:
        for tier in await pricing.list_tiers(db, active_only=False):
            print(f"#{tier.id} {tier.tier_name:<16} {format_money(tier.price_per_hour)}/hour")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="warnet-server", description="Warnet server administration")
    parser.add_argument("--skip-init", action="store_true", help="do not create tables/seed data first")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("create-user", help="create an admin or cashier account")
    p.add_argument("--username", required=True)
    p.add_argument("--password", help="ask interactively when omitted")
    p.add_argument("--role", choices=["admin", "cashier"], default="cashier")
    p.add_argument("--full-name")
    p.set_defaults(func=_create_user, password=None, full_name=None)

    p = sub.add_parser("set-password", help="reset a user's password")
    p.add_argument("--username", required=True)
    p.add_argument("--password", help="ask interactively when omitted")
    p.set_defaults(func=_set_password, password=None)

    sub.add_parser("list-users", help="list accounts").set_defaults(func=_list_users)
    sub.add_parser("list-pcs", help="list PCs, pricing tiers and ledger total").set_defaults(func=_list_pcs)
    sub.add_parser("list-tiers", help="list pricing tiers").set_defaults(func=_list_tiers)

    p = sub.add_parser("hide-pc", help="hide a PC from the grid without deleting its history")
    p.add_argument("--id", type=int, required=True)
    p.set_defaults(func=_hide_pc)

    p = sub.add_parser("delete-pc", help="delete a PC that has no transactions")
    p.add_argument("--id", type=int, required=True)
    p.set_defaults(func=_delete_pc)

    args = parser.parse_args(argv)

    async def run() -> None:
        if not args.skip_init:
            await init_db()
        await args.func(args)

    try:
        asyncio.run(run())
    except AppError as exc:
        print(f"Error: {exc.message}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
