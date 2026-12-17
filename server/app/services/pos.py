"""POS: selling products (F&B, aksesoris) at the counter, with a stock guard.

A sale is paid immediately (tunai / qris), optionally labelled with the seat it
was for. Selling more than the tracked stock is refused with the same wording
the Delta Billing HuB POS uses, so cashiers feel right at home.
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..errors import AppError
from ..models import PAY_METHODS, PAY_TUNAI, PosSale, PosSaleItem, Product, User, utcnow
from ..serializers import pos_sale_to_dict
from . import shifts as shift_service


async def list_products(db: AsyncSession, active_only: bool = True) -> list[Product]:
    query = select(Product).order_by(Product.sort_order, Product.id)
    if active_only:
        query = query.where(Product.is_active)
    return list((await db.scalars(query)).all())


async def get_product(db: AsyncSession, product_id: int) -> Product:
    product = await db.get(Product, product_id)
    if product is None:
        raise AppError(404, "product_not_found", "Product does not exist.")
    return product


async def create_product(
    db: AsyncSession, nama: str, harga: int, kategori: str | None, stok: int | None, is_active: bool, sort_order: int
) -> Product:
    nama = nama.strip()
    if not nama:
        raise AppError(422, "invalid_name", "Product name cannot be empty.")
    exists = (await db.scalars(select(Product).where(Product.nama == nama).limit(1))).first()
    if exists is not None:
        raise AppError(409, "product_exists", f"'{nama}' is already on the menu.")
    product = Product(nama=nama, harga=harga, kategori=(kategori or "").strip() or None,
                      stok=stok, is_active=is_active, sort_order=sort_order)
    db.add(product)
    await db.commit()
    return product


async def update_product(db: AsyncSession, product_id: int, **changes: Any) -> Product:
    product = await get_product(db, product_id)
    if "nama" in changes and changes["nama"] is not None:
        nama = changes["nama"].strip()
        if not nama:
            raise AppError(422, "invalid_name", "Product name cannot be empty.")
        clash = (await db.scalars(select(Product).where(Product.nama == nama, Product.id != product_id).limit(1))).first()
        if clash is not None:
            raise AppError(409, "product_exists", f"'{nama}' is already on the menu.")
        product.nama = nama
    for field in ("harga", "sort_order", "is_active"):
        if changes.get(field) is not None:
            setattr(product, field, changes[field])
    if "kategori" in changes:  # None = untouched; "" = cleared
        product.kategori = (changes["kategori"] or "").strip() or None
    if changes.get("stok") is not None:
        product.stok = changes["stok"]
    await db.commit()
    return product


async def sell(
    db: AsyncSession,
    user: User,
    items: list[tuple[int, int]],
    pay_method: str = PAY_TUNAI,
    seat: str | None = None,
    note: str | None = None,
) -> dict:
    if pay_method not in PAY_METHODS:
        raise AppError(422, "invalid_pay_method", "Payment method must be tunai or qris.")
    shift = await shift_service.get_active_shift(db)

    # merge duplicate lines first, then validate stock in one pass
    wanted: dict[int, int] = {}
    for product_id, qty in items:
        wanted[product_id] = wanted.get(product_id, 0) + qty
    lines: list[tuple[Product, int, int]] = []
    total = 0
    for product_id, qty in wanted.items():
        product = await get_product(db, product_id)
        if not product.is_active:
            raise AppError(409, "product_inactive", f"{product.nama} is no longer on the menu.")
        if product.stok is not None and product.stok < qty:
            raise AppError(409, "stok_kurang", f"Stok {product.nama} tidak cukup (sisa {product.stok}).")
        subtotal = product.harga * qty
        total += subtotal
        lines.append((product, qty, subtotal))

    sale = PosSale(
        shift_id=shift.id if shift else None,
        pay_method=pay_method,
        seat=(seat or "").strip() or None,
        note=(note or "").strip() or None,
        total=total,
        cashier=user.username,
        sold_at=utcnow(),
    )
    db.add(sale)
    await db.flush()
    for product, qty, subtotal in lines:
        db.add(
            PosSaleItem(
                sale_id=sale.id,
                product_id=product.id,
                nama=product.nama,
                harga=product.harga,
                qty=qty,
                subtotal=subtotal,
            )
        )
        if product.stok is not None:
            product.stok -= qty
    await db.commit()

    # re-read with items for the response (raise_on_lazy needs the explicit load)
    fresh = (
        await db.scalars(
            select(PosSale).options(selectinload(PosSale.items)).where(PosSale.id == sale.id)
        )
    ).first()
    return {"sale": pos_sale_to_dict(fresh, fresh.items), "shift_id": sale.shift_id}
