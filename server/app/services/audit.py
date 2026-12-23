"""Audit log, in-app notification bell, AppSetting helpers, and optional Telegram push."""
from __future__ import annotations

import json
import logging
import urllib.request
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import AppSetting, AuditLog, Notification, utcnow
from .qris_dynamic import DEFAULT_QRIS_MERCHANT, DEFAULT_QRIS_NMID, DEFAULT_QRIS_STATIC

log = logging.getLogger("warnet.audit")

DEFAULT_SETTINGS: dict[str, Any] = {
    "cafe_name": "Premium Gaming",
    "tagline": "PS Rental",
    "cafe_address": "",
    "cafe_phone": "",
    "logo_url": "/static/logo.png",
    "primary_color": "#00d4ff",
    "accent_color": "#ff1fb3",
    "public_url": "",
    "open_billing_block_minutes": 15,
    "open_billing_min_minutes": 30,
    "open_billing_grace_minutes": 5,
    "open_billing_rounding": 500,
    "cleaning_minutes": 0,
    "discount_pin_threshold_pct": 15,
    "saved_minutes_max": 300,
    "saved_minutes_expiry_days": 30,
    "tax_pbjt_hiburan_pct": 10,
    "tax_pbjt_fnb_pct": 10,
    "tax_pph_umkm_pct": 0.5,
    "tax_harga_termasuk": True,
    "running_text": "Selamat datang di Premium Gaming — PS Rental! Scan QRIS di TV atau kasir untuk mulai/tambah waktu.",
    "qris_merchant_name": DEFAULT_QRIS_MERCHANT,
    "qris_nmid": DEFAULT_QRIS_NMID,
    "qris_static_payload": DEFAULT_QRIS_STATIC,
    "self_order_enabled": True,
    "qris_auto_verify_enabled": False,
    "qris_webhook_secret": "warnet-qris-secret-change-me",
    "fonnte_enabled": False,
    "fonnte_token": "",
    "telegram_bot_token": "",
    "telegram_chat_id": "",
}

SENSITIVE_SETTING_KEYS = frozenset({
    "qris_webhook_secret",
    "fonnte_token",
    "telegram_bot_token",
    "telegram_chat_id",
})


async def get_all_settings(db: AsyncSession) -> dict[str, Any]:
    rows = (await db.scalars(select(AppSetting))).all()
    merged = dict(DEFAULT_SETTINGS)
    for r in rows:
        try:
            merged[r.key] = json.loads(r.value_json)
        except Exception:
            merged[r.key] = r.value_json
    return merged


async def get_setting(db: AsyncSession, key: str, default: Any = None) -> Any:
    row = await db.get(AppSetting, key)
    if row is None:
        return DEFAULT_SETTINGS.get(key, default)
    try:
        return json.loads(row.value_json)
    except Exception:
        return row.value_json


async def set_settings(db: AsyncSession, updates: dict[str, Any]) -> dict[str, Any]:
    for k, v in updates.items():
        if k not in DEFAULT_SETTINGS and not k.startswith("custom_"):
            continue
        encoded = json.dumps(v)
        row = await db.get(AppSetting, k)
        if row is None:
            db.add(AppSetting(key=k, value_json=encoded))
        else:
            row.value_json = encoded
            row.updated_at = utcnow()
    await db.flush()
    return await get_all_settings(db)


async def record_audit(
    db: AsyncSession,
    *,
    actor: str | None,
    action: str,
    target: str | None = None,
    detail: str | None = None,
    risk_points: int = 0,
) -> AuditLog:
    row = AuditLog(
        actor=actor,
        action=action,
        target=target,
        detail=detail,
        risk_points=max(0, int(risk_points)),
    )
    db.add(row)
    await db.flush()
    return row


async def notify(
    db: AsyncSession,
    *,
    category: str,
    severity: str,
    title: str,
    body: str | None = None,
    link_tab: str | None = None,
    push_telegram: bool = False,
) -> Notification:
    row = Notification(
        category=category,
        severity=severity,
        title=title,
        body=body,
        link_tab=link_tab,
    )
    db.add(row)
    await db.flush()
    if push_telegram:
        token = str(await get_setting(db, "telegram_bot_token", "") or "").strip()
        chat_id = str(await get_setting(db, "telegram_chat_id", "") or "").strip()
        if token and chat_id:
            _send_telegram_bg(token, chat_id, f"[{severity.upper()}] {title}\n{body or ''}".strip())
    return row


def _send_telegram_bg(token: str, chat_id: str, text: str) -> None:
    try:
        url = f"https://api.telegram.org/bot{token}/sendMessage"
        payload = json.dumps({"chat_id": chat_id, "text": text}).encode("utf-8")
        req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"}, method="POST")
        urllib.request.urlopen(req, timeout=4).read()
    except Exception as exc:
        log.debug("Telegram push skipped: %s", exc)
