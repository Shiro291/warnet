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

import logging
import secrets
from datetime import timedelta

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..config import settings
from ..database import get_db
from ..deps import get_current_user
from ..errors import AppError
from ..models import PC, Session, TVPairing, User, utcnow
from ..schemas import TVPairingApproveRequest, TVPairingStartRequest
from ..serializers import iso, pc_to_dict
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


def _tv_status_payload(pc: PC, now) -> dict:
    session = pc_service.effective_session(pc, now)
    sisa = pc_service.remaining_seconds(session.expires_at, now) if session else 0
    return {
        "unit": pc.name,
        "unit_id": pc.id,
        "device_type": pc.device_type,
        "cafe_name": settings.cafe_name,
        "server_time": iso(now),
        "server_time_ms": int(now.timestamp() * 1000),
        "layar": LAYAR_BERJALAN if session else LAYAR_SIAGA,
        "sisa_detik": sisa,
        "sesi": {
            "tier": session.tier_name,
            "total_menit": session.minutes_purchased + session.minutes_added,
            "berakhir_pada": iso(session.expires_at),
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
async def list_pairings(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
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
    user: User = Depends(get_current_user),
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
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Withdraw a code (typed the wrong number, TV walked away, ...)."""
    result = await db.execute(delete(TVPairing).where(TVPairing.kode == payload.kode))
    await db.commit()
    return {"ok": True, "deleted": result.rowcount or 0}
