"""REST + WebSocket routers mounted under /api."""
from fastapi import APIRouter

from . import auth, pcs, pricing, reports, sessions, setup, transactions, tv, ws_admin, ws_agent

api_router = APIRouter(prefix="/api")
for router in (auth.router, pcs.router, sessions.router, pricing.router, transactions.router, reports.router, setup.router, tv.router):
    api_router.include_router(router)
api_router.include_router(ws_agent.router)
api_router.include_router(ws_admin.router)
