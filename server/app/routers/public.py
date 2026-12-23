"""Public mobile-friendly endpoints: Billboard, Self-Booking, Lounge Queue, Self-Pay, Tournament Bracket."""
from __future__ import annotations

import io
import secrets
from datetime import datetime, timedelta

import qrcode
import qrcode.image.svg
from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..config import settings
from ..database import get_db
from ..errors import AppError
from ..models import Booking, LoungeQueue, PC, Pricing, TVAdSlide, Tournament, TournamentMatch, TournamentParticipant, utcnow
from ..serializers import iso, pc_to_dict, pricing_to_dict
from ..services import audit as audit_service
from ..services import pcs as pc_service
from ..services.qris_dynamic import DEFAULT_QRIS_MERCHANT, DEFAULT_QRIS_NMID, DEFAULT_QRIS_STATIC, build_dynamic_qris

router = APIRouter(prefix="/public", tags=["public"])


@router.get("/qr")
async def public_qr(text: str = Query(min_length=1, max_length=512)) -> Response:
    """Generate a crisp SVG QR code locally (no external service)."""
    img = qrcode.make(text, image_factory=qrcode.image.svg.SvgPathImage, box_size=8, border=2)
    buf = io.BytesIO()
    img.save(buf)
    return Response(content=buf.getvalue(), media_type="image/svg+xml", headers={"Cache-Control": "public, max-age=86400"})


@router.get("/qris-payload")
async def public_qris_payload(amount: int = Query(default=0, ge=0, le=100_000_000), db: AsyncSession = Depends(get_db)) -> dict:
    """Build static or dynamic EMVCo QRIS payload (with exact nominal & recalculated CRC16)."""
    static_raw = str(await audit_service.get_setting(db, "qris_static_payload", DEFAULT_QRIS_STATIC) or DEFAULT_QRIS_STATIC)
    merchant = str(await audit_service.get_setting(db, "qris_merchant_name", DEFAULT_QRIS_MERCHANT) or DEFAULT_QRIS_MERCHANT)
    nmid = str(await audit_service.get_setting(db, "qris_nmid", DEFAULT_QRIS_NMID) or DEFAULT_QRIS_NMID)
    payload = build_dynamic_qris(static_raw, amount if amount > 0 else None)
    return {
        "merchant_name": merchant,
        "nmid": nmid,
        "amount": amount,
        "is_dynamic": amount > 0,
        "payload": payload,
        "static_image_url": "/static/qris.jpg",
    }


@router.get("/qris-svg")
async def public_qris_svg(amount: int = Query(default=0, ge=0, le=100_000_000), db: AsyncSession = Depends(get_db)) -> Response:
    """Render scannable SVG QRIS code (dynamic with exact IDR amount when amount > 0)."""
    static_raw = str(await audit_service.get_setting(db, "qris_static_payload", DEFAULT_QRIS_STATIC) or DEFAULT_QRIS_STATIC)
    payload = build_dynamic_qris(static_raw, amount if amount > 0 else None)
    img = qrcode.make(payload, image_factory=qrcode.image.svg.SvgPathImage, box_size=8, border=2)
    buf = io.BytesIO()
    img.save(buf)
    return Response(content=buf.getvalue(), media_type="image/svg+xml", headers={"Cache-Control": "no-store"})


@router.get("/billboard")
async def public_billboard(db: AsyncSession = Depends(get_db)) -> dict:
    now = utcnow()
    pcs = await pc_service.list_pcs(db, include_hidden=False)
    tiers = (await db.scalars(select(Pricing).where(Pricing.is_active.is_(True)).order_by(Pricing.sort_order))).all()
    slides = (await db.scalars(select(TVAdSlide).where(TVAdSlide.is_active.is_(True)).order_by(TVAdSlide.sort_order))).all()
    tournaments = (await db.scalars(select(Tournament).where(Tournament.status.in_(["pendaftaran", "berjalan"])).order_by(Tournament.id.desc()))).all()
    queue = (await db.scalars(select(LoungeQueue).where(LoungeQueue.status.in_(["antre", "ditahan"])).order_by(LoungeQueue.created_at))).all()
    return {
        "cafe_name": await audit_service.get_setting(db, "cafe_name", settings.cafe_name),
        "running_text": await audit_service.get_setting(db, "running_text", ""),
        "logo_url": "/static/logo.png",
        "qris_merchant_name": await audit_service.get_setting(db, "qris_merchant_name", DEFAULT_QRIS_MERCHANT),
        "qris_nmid": await audit_service.get_setting(db, "qris_nmid", DEFAULT_QRIS_NMID),
        "qris_image_url": "/static/qris.jpg",
        "pcs": [
            {
                "id": p.id, "name": p.name, "device_type": p.device_type, "status": p.status,
                "kategori": p.kategori, "is_cleaning": bool(p.cleaning_until and p.cleaning_until > now),
                "remaining_seconds": pc_to_dict(p, now)["remaining_seconds"],
            }
            for p in pcs
        ],
        "tiers": [pricing_to_dict(t) for t in tiers],
        "slides": [{"id": s.id, "title": s.title, "image_url": s.image_url, "duration_sec": s.duration_sec} for s in slides if not s.expires_at or s.expires_at > now],
        "tournaments": [{"slug": t.slug, "nama": t.nama, "game": t.game, "status": t.status, "hadiah": t.hadiah} for t in tournaments],
        "queue_count": len(queue),
        "server_time": iso(now),
    }


class PublicBookingRequest(BaseModel):
    customer_name: str = Field(min_length=1, max_length=128)
    customer_hp: str = Field(min_length=6, max_length=32)
    device_type: str = Field(default="ps", max_length=8)
    duration_minutes: int = Field(default=60, ge=30, le=480)
    note: str | None = Field(default=None, max_length=255)


@router.post("/booking", status_code=status.HTTP_201_CREATED)
async def public_create_booking(payload: PublicBookingRequest, db: AsyncSession = Depends(get_db)) -> dict:
    b = Booking(
        kode=f"BK-{secrets.token_hex(3).upper()}",
        customer_name=payload.customer_name.strip(),
        customer_hp=payload.customer_hp.strip(),
        device_type=payload.device_type,
        start_at=utcnow() + timedelta(minutes=30),
        duration_minutes=payload.duration_minutes,
        status="menunggu",
        note=payload.note,
    )
    db.add(b)
    await audit_service.notify(
        db, category="booking", severity="info",
        title=f"Booking Baru ({b.kode})", body=f"{b.customer_name} ({b.device_type.upper()}, {b.duration_minutes}m)",
        link_tab="ops",
    )
    await db.commit()
    return {"kode": b.kode, "status": b.status, "start_at": iso(b.start_at)}


class PublicQueueRequest(BaseModel):
    customer_name: str = Field(min_length=1, max_length=128)
    customer_hp: str | None = Field(default=None, max_length=32)
    device_type: str = Field(default="ps", max_length=8)


@router.post("/queue", status_code=status.HTTP_201_CREATED)
async def public_join_queue(payload: PublicQueueRequest, db: AsyncSession = Depends(get_db)) -> dict:
    q = LoungeQueue(
        customer_name=payload.customer_name.strip(),
        customer_hp=payload.customer_hp,
        device_type=payload.device_type,
    )
    db.add(q)
    await audit_service.notify(
        db, category="antrean", severity="info",
        title=f"Antrean Baru: {q.customer_name}", body=f"Unit {q.device_type.upper()}", link_tab="ops",
    )
    await db.commit()
    return {"id": q.id, "status": q.status}


@router.get("/main/{tv_token}")
async def public_self_pay_info(tv_token: str, db: AsyncSession = Depends(get_db)) -> dict:
    now = utcnow()
    pc = (await db.scalars(select(PC).where(PC.tv_token == tv_token).options(selectinload(PC.current_session)))).first()
    if pc is None or pc.is_hidden:
        raise AppError(404, "not_found", "Unit TV tidak ditemukan.")
    tiers = (await db.scalars(select(Pricing).where(Pricing.is_active.is_(True)).order_by(Pricing.sort_order))).all()
    return {
        "unit": pc.name,
        "device_type": pc.device_type,
        "cafe_name": await audit_service.get_setting(db, "cafe_name", settings.cafe_name),
        "logo_url": "/static/logo.png",
        "qris_static_payload": await audit_service.get_setting(db, "qris_static_payload", DEFAULT_QRIS_STATIC),
        "qris_merchant_name": await audit_service.get_setting(db, "qris_merchant_name", DEFAULT_QRIS_MERCHANT),
        "qris_nmid": await audit_service.get_setting(db, "qris_nmid", DEFAULT_QRIS_NMID),
        "qris_image_url": "/static/qris.jpg",
        "tiers": [pricing_to_dict(t) for t in tiers],
        "status": pc_to_dict(pc, now),
    }


@router.get("/turnamen/{slug}")
async def public_tournament(slug: str, db: AsyncSession = Depends(get_db)) -> dict:
    t = (await db.scalars(select(Tournament).where(Tournament.slug == slug))).first()
    if t is None:
        raise AppError(404, "not_found", "Turnamen tidak ditemukan.")
    parts = (await db.scalars(select(TournamentParticipant).where(TournamentParticipant.tournament_id == t.id))).all()
    matches = (await db.scalars(select(TournamentMatch).where(TournamentMatch.tournament_id == t.id).order_by(TournamentMatch.round_no, TournamentMatch.match_no))).all()
    return {
        "tournament": {"nama": t.nama, "game": t.game, "format": t.format, "hadiah": t.hadiah, "status": t.status},
        "participants": [{"nama": p.nama} for p in parts],
        "matches": [
            {"round_no": m.round_no, "match_no": m.match_no, "player_a": m.player_a, "player_b": m.player_b, "score_a": m.score_a, "score_b": m.score_b, "winner": m.winner, "status": m.status}
            for m in matches
        ],
    }
