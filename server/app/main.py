"""FastAPI application factory, lifespan (DB init + background jobs) and static dashboard."""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import __version__
from .config import DEFAULT_ENROLL_SECRET, SERVER_DIR, settings
from .database import SessionLocal, engine, init_db
from .deps import get_current_user
from .errors import AppError
from .formatting import display_settings
from .models import User, utcnow
from .realtime import manager
from .routers import api_router
from .serializers import iso, user_to_dict
from .services import pcs as pc_service
from .services import reports
from .services.janitor import janitor

logging.basicConfig(level=settings.log_level.upper(), format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
log = logging.getLogger("warnet.main")

STATIC_DIR = SERVER_DIR / "app" / "static"
INITIAL_PASSWORD_FILE = "initial-admin-password.txt"


async def app_error_handler(_request: Request, exc: AppError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code, content={"detail": exc.message, "code": exc.code, **exc.extra}
    )


async def http_error_handler(_request: Request, exc: StarletteHTTPException) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": str(exc.detail), "code": f"http_{exc.status_code}"},
        headers=dict(exc.headers) if exc.headers else None,
    )


async def validation_error_handler(_request: Request, exc: RequestValidationError) -> JSONResponse:
    errors = exc.errors()
    first = errors[0] if errors else {}
    location = ".".join(str(part) for part in first.get("loc", []) if part not in ("body", "query", "path"))
    message = first.get("msg", "Invalid value")
    return JSONResponse(
        status_code=422,
        content={"detail": f"{location}: {message}" if location else message, "code": "validation_error"},
    )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    generated_password = await init_db()
    if generated_password:
        password_file = settings.data_dir / INITIAL_PASSWORD_FILE
        password_file.write_text(
            f"Admin account '{settings.admin_username}' was created on first start.\n"
            f"Password: {generated_password}\n"
            "This file deletes itself after the first sign-in. Change the password in the dashboard.\n",
            encoding="utf-8",
        )
        log.warning("=" * 66)
        log.warning("Admin account '%s' created. Password: %s", settings.admin_username, generated_password)
        log.warning("It is also saved to %s and deleted after the first sign-in.", password_file)
        log.warning("=" * 66)
    if settings.agent_enroll_secret == DEFAULT_ENROLL_SECRET:
        log.warning("WARNET_AGENT_ENROLL_SECRET is still the default - set your own before deploying agents")

    async with SessionLocal() as db:  # agents reconnect on their own and flip back online
        await pc_service.mark_all_offline(db)
    janitor.start()
    log.info("Warnet server v%s listening on http://%s:%s", __version__, settings.host, settings.port)
    try:
        yield
    finally:
        await janitor.stop()
        for link in list(manager.links.values()):
            await link.close(1001, "server shutting down")
        await engine.dispose()
        log.info("Warnet server stopped")


def create_app() -> FastAPI:
    app = FastAPI(
        title="Warnet Management API",
        version=__version__,
        lifespan=lifespan,
        docs_url="/api/docs",
        redoc_url=None,
        openapi_url="/api/openapi.json",
    )
    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
            allow_methods=["*"],
            allow_headers=["*"],
        )
    app.add_exception_handler(AppError, app_error_handler)
    app.add_exception_handler(StarletteHTTPException, http_error_handler)
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.include_router(api_router)

    @app.get("/api/health", tags=["system"])
    async def health() -> dict:
        """Public endpoint the agents' ``doctor`` command uses to test connectivity."""
        async with SessionLocal() as db:
            counts = await pc_counts(db)
        return {
            "status": "ok",
            "version": __version__,
            "server_time": iso(utcnow()),
            "pcs_online": counts["online"],
            "pcs_total": counts["total"],
        }

    @app.get("/api/meta", tags=["system"])
    async def meta(user: User = Depends(get_current_user)) -> dict:
        return {**display_settings(), "user": user_to_dict(user), "server_time": iso(utcnow())}

    @app.get("/", include_in_schema=False)
    async def dashboard() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html", media_type="text/html")

    @app.get("/tv", include_in_schema=False)
    @app.get("/tv/{tv_token}", include_in_schema=False)
    async def tv_kiosk() -> FileResponse:
        """The TV-side kiosk page (pairing when opened at /tv, running at /tv/{token})."""
        return FileResponse(STATIC_DIR / "tv.html", media_type="text/html")

    @app.get("/play/{tv_token}", include_in_schema=False)
    async def phone_play_page() -> FileResponse:
        """Phone destination after scanning a TV QR code (auto-login & start saved time)."""
        return FileResponse(STATIC_DIR / "play.html", media_type="text/html")

    @app.get("/invoice/{receipt_token}", include_in_schema=False)
    async def invoice_page() -> FileResponse:
        """Public downloadable invoice page (used as link in free-tier Fonnte WhatsApp messages)."""
        return FileResponse(STATIC_DIR / "invoice.html", media_type="text/html")

    @app.get("/member", include_in_schema=False)
    @app.get("/login", include_in_schema=False)
    @app.get("/daftar", include_in_schema=False)
    async def member_portal_page() -> FileResponse:
        """Unified landing/login/dashboard entry (auto-routes by role)."""
        return FileResponse(STATIC_DIR / "index.html", media_type="text/html")

    @app.get("/billboard", include_in_schema=False)
    @app.get("/booking", include_in_schema=False)
    @app.get("/main/{tv_token}", include_in_schema=False)
    @app.get("/turnamen/{slug}", include_in_schema=False)
    async def public_portal() -> FileResponse:
        """Mobile-first public portal (Billboard, Self-Booking/Queue, Self-Pay, Tournament Bracket)."""
        return FileResponse(STATIC_DIR / "public.html", media_type="text/html")

    @app.get("/favicon.ico", include_in_schema=False)
    async def favicon() -> FileResponse:
        fav = STATIC_DIR / "favicon.png"
        if fav.exists():
            return FileResponse(fav, media_type="image/png")
        return FileResponse(STATIC_DIR / "logo.jpg", media_type="image/jpeg")

    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
    return app


async def pc_counts(db) -> dict:
    """Online / total PC counts for the health endpoint."""
    online = total = 0
    for pc in await pc_service.list_pcs(db, include_hidden=True):
        total += 1
        online += pc_service.is_online(pc)
    return {"online": online, "total": total}


app = create_app()
