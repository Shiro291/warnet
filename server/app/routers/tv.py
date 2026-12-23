"""TV kiosk endpoints: status polling, "call the cashier" and 6-digit pairing.

The kiosk page (static/tv.html, opened at /tv or /tv/{token} on the Android TV
browser) is the TV-side of the console story: the unit itself has no agent, so
the TV shows the countdown and the cashier's dashboard gets the alarm.

Authentication model: the per-unit tv_token in the URL is the credential
(handed out once through pairing).  The pairing endpoints are public but only
ever *give out* a token after a cashier has typed the matching code in the
dashboard.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
import time
from datetime import timedelta

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..config import settings
from ..database import get_db
from ..deps import require_staff
from ..errors import AppError
from ..models import PC, Session, TVAdSlide, TVPairing, User, utcnow
from ..schemas import TVPairingApproveRequest, TVPairingStartRequest
from ..security import verify_password
from ..serializers import iso, pc_to_dict
from ..services import audit as audit_service
from ..services import pcs as pc_service

router = APIRouter(prefix="/tv", tags=["tv"])
log = logging.getLogger("warnet.tv")

# what the status payload calls the screen state (the kiosk page renders these)
LAYAR_SIAGA = "siaga"          # no session: waiting for the cashier to sell time
LAYAR_BERJALAN = "berjalan"    # session running, sisa_detik > 0
LAYAR_HABIS = "habis"          # time is up, waiting for checkout

# how long after an expired session the kiosk keeps saying "time is up, pay at
# the cashier" (the janitor closes the session itself within a second)
HABIS_LINGER_MINUTES = 30


async def _load_tv(db: AsyncSession, token: str) -> PC:
    pc = (
        await db.scalars(
            select(PC).where(PC.tv_token == token).options(selectinload(PC.current_session))
        )
    ).first()
    if pc is None or pc.is_hidden:
        raise AppError(404, "tv_unknown", "This TV screen link is not valid anymore.")
    return pc


def _emergency_code(tv_token: str, step_offset: int = 0) -> str:
    step = int(time.time() // 300) + step_offset  # 5-minute window
    digest = hmac.new(tv_token.encode("utf-8"), str(step).encode("utf-8"), hashlib.sha256).digest()
    num = int.from_bytes(digest[:4], "big") % 1_000_000
    return f"{num:06d}"


def _tv_status_payload(pc: PC, now) -> dict:
    session = pc_service.effective_session(pc, now)
    if session:
        if session.paused_at is not None:
            sisa = max(0, int((session.expires_at - session.paused_at).total_seconds()))
        else:
            sisa = pc_service.remaining_seconds(session.expires_at, now)
        elapsed = max(0, int(((session.paused_at or now) - session.started_at).total_seconds()) - (session.paused_total_seconds or 0))
    else:
        sisa = 0
        elapsed = 0
    is_cleaning = bool(pc.cleaning_until and pc.cleaning_until > now)
    layar = LAYAR_BERJALAN if session else ("dibersihkan" if is_cleaning else LAYAR_SIAGA)
    return {
        "unit": pc.name,
        "unit_id": pc.id,
        "device_type": pc.device_type,
        "cafe_name": settings.cafe_name,
        "server_time": iso(now),
        "server_time_ms": int(now.timestamp() * 1000),
        "layar": layar,
        "sisa_detik": sisa,
        "elapsed_seconds": elapsed,
        "is_open_billing": bool(session.is_open_billing) if session else False,
        "is_paused": bool(session and session.paused_at is not None),
        "is_cleaning": is_cleaning,
        "cleaning_until": iso(pc.cleaning_until),
        "hdmi_label": (session.hdmi_label if session else pc.active_hdmi),
        "catatan": pc.catatan,
        "sesi": {
            "tier": session.tier_name,
            "total_menit": session.minutes_purchased + session.minutes_added,
            "berakhir_pada": iso(session.expires_at),
            "is_open_billing": bool(session.is_open_billing),
            "is_paused": session.paused_at is not None,
        } if session else None,
        "pengaturan": {"ambang_menit": 5},  # countdown turns amber at this threshold
    }


@router.get("/{tv_token}/status")
async def tv_status(tv_token: str, db: AsyncSession = Depends(get_db)) -> dict:
    """What the kiosk page polls every few seconds (and what it re-derives every
    second from server_time_ms in between, so the timer keeps ticking offline)."""
    now = utcnow()
    pc = await _load_tv(db, tv_token)
    payload = _tv_status_payload(pc, now)
    if payload["sesi"] is None:
        # keep saying "time is up" for a while after the janitor closed the
        # session, so a page reload still tells the customer to go and pay
        recent = (
            await db.scalars(
                select(Session)
                .where(
                    Session.pc_id == pc.id,
                    Session.ended_at >= now - timedelta(minutes=HABIS_LINGER_MINUTES),
                )
                .order_by(Session.ended_at.desc())
                .limit(1)
            )
        ).first()
        if recent is not None and recent.end_reason == "expired":
            payload["layar"] = LAYAR_HABIS
    pc.last_seen_at = now  # TV heartbeat; only agent units are ever marked offline
    slides = (
        await db.scalars(
            select(TVAdSlide)
            .where(TVAdSlide.is_active.is_(True))
            .order_by(TVAdSlide.sort_order, TVAdSlide.id)
        )
    ).all()
    payload["slides"] = [
        {"id": s.id, "title": s.title, "image_url": s.image_url, "duration_sec": s.duration_sec}
        for s in slides
        if (s.expires_at is None or s.expires_at > now)
    ]
    payload["running_text"] = await audit_service.get_setting(db, "running_text", "")
    payload["cafe_name"] = await audit_service.get_setting(db, "cafe_name", settings.cafe_name)
    payload["qris_static_payload"] = await audit_service.get_setting(db, "qris_static_payload", "")
    payload["qris_merchant_name"] = await audit_service.get_setting(db, "qris_merchant_name", "PREMIUM GAMING - GAME")
    payload["qris_nmid"] = await audit_service.get_setting(db, "qris_nmid", "ID1026670759228")
    payload["qris_image_url"] = "/static/qris.jpg"
    payload["logo_url"] = "/static/logo.png"
    await db.commit()
    return payload


@router.post("/{tv_token}/panggil", status_code=status.HTTP_204_NO_CONTENT)
async def call_cashier(tv_token: str, db: AsyncSession = Depends(get_db)) -> Response:
    """The customer presses "panggil kasir" on the TV: the dashboards get a
    banner + beep, the same alarm bar that handles expired units."""
    now = utcnow()
    pc = await _load_tv(db, tv_token)
    await db.commit()
    await pc_service.record_event(pc.id, "kasir_dipanggil", {"unit": pc.name, "tv": True})
    await pc_service.broadcast_message({"type": "tv_call", "pc": pc_to_dict(pc, now)})
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- pairing (public side: what the TV does) ---------------------------------
@router.post("/pairing")
async def start_pairing(payload: TVPairingStartRequest | None, db: AsyncSession = Depends(get_db)) -> dict:
    """A TV without a token asks for a code. It shows the code on screen and
    polls /tv/pairing/cek until the cashier types the code in the dashboard."""
    now = utcnow()
    # expired rows are garbage from TVs nobody approved; drop them first
    await db.execute(delete(TVPairing).where(TVPairing.expires_at <= now))
    pending = (await db.scalars(select(TVPairing))).all()
    if len(pending) >= 20:
        raise AppError(429, "pairing_busy", "Too many pending pairing codes — try again in a few minutes.")
    for _ in range(20):  # 6-digit code that is not in use
        kode = f"{secrets.randbelow(1_000_000):06d}"
        if not any(p.kode == kode for p in pending):
            break
    else:  # pragma: no cover - 20 rows out of a million codes
        raise AppError(503, "pairing_busy", "Could not pick a free pairing code, try again.")
    pairing = TVPairing(
        kode=kode,
        device_label=(payload.nama_perangkat if payload else None) or "TV",
        expires_at=now + timedelta(minutes=settings.tv_pairing_minutes),
    )
    db.add(pairing)
    await db.commit()
    return {
        "kode": kode,
        "kadaluarsa_detik": settings.tv_pairing_minutes * 60,
        "nama_perangkat": pairing.device_label,
    }


@router.get("/pairing/cek")
async def check_pairing(kode: str = Query(min_length=6, max_length=6), db: AsyncSession = Depends(get_db)) -> dict:
    """Polled by the TV every 3 s. Once approved it delivers the token ONCE:
    the row is deleted, so the code can never be replayed."""
    now = utcnow()
    pairing = (await db.scalars(select(TVPairing).where(TVPairing.kode == kode))).first()
    if pairing is None:
        raise AppError(404, "pairing_not_found", "Unknown or already used pairing code — request a new one.")
    if pairing.expires_at <= now:
        await db.delete(pairing)
        await db.commit()
        raise AppError(404, "pairing_expired", "The pairing code expired — request a new one.")
    if pairing.approved_pc_id is None:
        return {"status": "menunggu"}
    pc = await db.get(PC, pairing.approved_pc_id)
    await db.delete(pairing)  # one-time handover
    await db.commit()
    if pc is None or not pc.tv_token:
        raise AppError(409, "pairing_invalid", "The unit no longer exists — request a new code.")
    await pc_service.record_event(pc.id, "tv_paired", {"kode": kode, "device_label": pairing.device_label})
    return {"status": "disetujui", "token": pc.tv_token, "unit": pc.name, "device_type": pc.device_type}


# --- pairing (dashboard side: what the cashier does) -------------------------
@router.get("/pairing/daftar")
async def list_pairings(user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)) -> dict:
    """Active codes, so the cashier can match the number on the TV screen."""
    now = utcnow()
    rows = (await db.scalars(select(TVPairing).where(TVPairing.expires_at > now).order_by(TVPairing.created_at))).all()
    return {
        "pairings": [
            {"kode": p.kode, "nama_perangkat": p.device_label, "dibuat_pada": iso(p.created_at)}
            for p in rows
        ]
    }


@router.post("/pairing/approve")
async def approve_pairing(
    payload: TVPairingApproveRequest,
    user: User = Depends(require_staff),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Type the code shown on the TV + pick the unit it hangs on. The TV gets
    its token on the next poll; a unit that never had one gets it here."""
    pc = await pc_service.load_pc(db, payload.pc_id)
    if pc.device_type == "pc":
        raise AppError(409, "not_tv_unit", f"{pc.name} is an agent PC — pair it with SETUP-AGENT.bat instead.")
    if not pc.tv_token:
        pc.tv_token = secrets.token_hex(16)
    pairing = (await db.scalars(select(TVPairing).where(TVPairing.kode == payload.kode))).first()
    if pairing is None or pairing.expires_at <= utcnow():
        raise AppError(404, "pairing_not_found", "Unknown or expired pairing code — ask the TV to request a new one.")
    pairing.approved_pc_id = pc.id
    await db.commit()
    await pc_service.record_event(pc.id, "tv_pairing_approved", {"kode": payload.kode, "by": user.username})
    return {"ok": True, "kode": payload.kode, "unit": pc.name, "tv_token": pc.tv_token}


@router.post("/pairing/batal")
async def cancel_pairing(
    payload: TVPairingApproveRequest,
    user: User = Depends(require_staff),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Withdraw a code (typed the wrong number, TV walked away, ...)."""
    result = await db.execute(delete(TVPairing).where(TVPairing.kode == payload.kode))
    await db.commit()
    return {"ok": True, "deleted": result.rowcount or 0}


class TVPinVerifyRequest(BaseModel):
    pin: str = Field(min_length=4, max_length=12)


@router.post("/{tv_token}/verify-pin")
async def verify_tv_pin(tv_token: str, payload: TVPinVerifyRequest, db: AsyncSession = Depends(get_db)) -> dict:
    """Verify either staff PIN or the 6-digit offline emergency code on the TV screen."""
    pc = await _load_tv(db, tv_token)
    code = payload.pin.strip()
    if code in (_emergency_code(tv_token, 0), _emergency_code(tv_token, -1)):
        await pc_service.record_event(pc.id, "tv_emergency_unlock", {"unit": pc.name})
        return {"ok": True, "kind": "emergency"}
    users = (await db.scalars(select(User).where(User.is_active.is_(True), User.pin_hash.is_not(None)))).all()
    for u in users:
        if u.pin_hash and verify_password(code, u.pin_hash):
            await pc_service.record_event(pc.id, "tv_staff_pin", {"unit": pc.name, "user": u.username})
            return {"ok": True, "kind": "staff", "user": u.username}
    raise AppError(403, "invalid_pin", "PIN atau kode darurat salah.")


@router.get("/{pc_id}/emergency-code")
async def get_emergency_code(
    pc_id: int, user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)
) -> dict:
    pc = await pc_service.load_pc(db, pc_id)
    if not pc.tv_token:
        raise AppError(409, "no_tv_token", f"{pc.name} belum dipasangkan dengan TV.")
    return {"code": _emergency_code(pc.tv_token, 0), "valid_seconds": 300}


class TVRemoteRequest(BaseModel):
    action: str = Field(min_length=1, max_length=32)  # running_text | announcement | hdmi | bypass
    value: str | None = Field(default=None, max_length=500)


@router.post("/{pc_id}/remote")
async def send_tv_remote(
    pc_id: int, payload: TVRemoteRequest, user: User = Depends(require_staff), db: AsyncSession = Depends(get_db)
) -> dict:
    pc = await pc_service.load_pc(db, pc_id)
    if payload.action == "running_text":
        await audit_service.set_settings(db, {"running_text": payload.value or ""})
        await db.commit()
    elif payload.action == "hdmi" and payload.value is not None:
        pc.active_hdmi = payload.value
        await db.commit()
        await pc_service.broadcast_pc(pc)
    await pc_service.broadcast_message({
        "type": "tv_remote", "pc_id": pc.id, "unit": pc.name, "action": payload.action, "value": payload.value,
    })
    return {"ok": True}
