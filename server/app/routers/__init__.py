"""REST + WebSocket routers mounted under /api."""
from fastapi import APIRouter

from . import (
    auth,
    expenses,
    finance,
    member_portal,
    operations,
    pcs,
    platform,
    pricing,
    products,
    public,
    reports,
    self_orders,
    sessions,
    setup,
    shifts,
    transactions,
    tv,
    ws_admin,
    ws_agent,
)

api_router = APIRouter(prefix="/api")
for router in (
    auth.router, pcs.router, sessions.router, pricing.router, transactions.router, reports.router,
    setup.router, tv.router, shifts.router, expenses.router, products.router,
    operations.router, finance.router, public.router, self_orders.router,
    member_portal.router, platform.router,
):
    api_router.include_router(router)
api_router.include_router(ws_agent.router)
api_router.include_router(ws_admin.router)
