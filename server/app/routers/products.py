"""Product menu (F&B, aksesoris) + POS sale at the counter."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_db
from ..deps import get_current_user, require_admin
from ..models import User
from ..schemas import PosSaleRequest, ProductCreateRequest, ProductUpdateRequest
from ..serializers import product_to_dict
from ..services import pos as pos_service
from ..services import shifts as shift_service

router = APIRouter(tags=["pos"])


@router.get("/products")
async def list_products(
    active_only: bool = True,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """The cashier menu (active items only); admins pass active_only=false to see all."""
    return {"products": [product_to_dict(p) for p in await pos_service.list_products(db, active_only)]}


@router.post("/products", status_code=201)
async def create_product(
    payload: ProductCreateRequest,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict:
    product = await pos_service.create_product(
        db, payload.nama, payload.harga, payload.kategori, payload.stok, payload.is_active, payload.sort_order
    )
    return {"product": product_to_dict(product)}


@router.patch("/products/{product_id}")
async def update_product(
    product_id: int,
    payload: ProductUpdateRequest,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict:
    product = await pos_service.update_product(
        db, product_id,
        nama=payload.nama, harga=payload.harga, kategori=payload.kategori,
        stok=payload.stok, is_active=payload.is_active, sort_order=payload.sort_order,
    )
    return {"product": product_to_dict(product)}


@router.delete("/products/{product_id}")
async def deactivate_product(
    product_id: int,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Take a product off the menu (the ledger keeps it; history never changes)."""
    product = await pos_service.update_product(db, product_id, is_active=False)
    return {"product": product_to_dict(product)}


@router.post("/pos/sale", status_code=201)
async def pos_sale(
    payload: PosSaleRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Sell items at the counter (paid now); tracked stock is guarded and decremented."""
    return await pos_service.sell(
        db, user,
        [(i.product_id, i.qty) for i in payload.items],
        payload.pay_method, payload.seat, payload.note,
    )


@router.get("/pos/sales")
async def recent_sales(
    limit: int = Query(default=10, ge=1, le=50),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """The newest counter sales with their item lines (for the Kasir tab)."""
    return {"sales": await shift_service.recent_pos_sales(db, limit)}
