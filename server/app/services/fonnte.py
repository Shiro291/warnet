"""WhatsApp validation/normalization and Fonnte API integration (https://api.fonnte.com/send)."""
from __future__ import annotations

import json
import logging
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from . import audit as audit_service

log = logging.getLogger("warnet.fonnte")
FONNTE_SEND_URL = "https://api.fonnte.com/send"


def normalize_whatsapp(raw: str | None) -> str | None:
    """Normalize Indonesian / international WA numbers to digits starting with country code.

    Examples:
      '0812-3456-7890' -> '6281234567890'
      '+62 812 3456 7890' -> '6281234567890'
      '81234567890' -> '6281234567890'
    Returns None when invalid (too short/long or not digits).
    """
    if not raw:
        return None
    s = re.sub(r"[\s\-\(\)\+\.]", "", str(raw).strip())
    if not s.isdigit():
        return None
    if s.startswith("08"):
        s = "62" + s[1:]
    elif s.startswith("8") and 9 <= len(s) <= 13:
        s = "62" + s
    elif s.startswith("0"):
        s = "62" + s[1:]
    if not (10 <= len(s) <= 15):
        return None
    if s.startswith("62") and not s.startswith("628"):
        return None
    return s


def send_whatsapp_raw(token: str, target: str, message: str) -> dict[str, Any]:
    """Synchronously post a WhatsApp message via Fonnte API."""
    norm = normalize_whatsapp(target)
    if not norm:
        return {"sent": False, "reason": "invalid_whatsapp"}
    if not token:
        return {"sent": False, "reason": "not_configured"}

    form = urllib.parse.urlencode({"target": norm, "message": message}).encode("utf-8")
    req = urllib.request.Request(
        FONNTE_SEND_URL,
        data=form,
        headers={
            "Authorization": token,
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(body)
            except Exception:
                parsed = {"raw": body}
            ok = bool(parsed.get("status", True)) if isinstance(parsed, dict) else True
            return {"sent": ok, "target": norm, "response": parsed}
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")
        log.warning("Fonnte HTTP %s: %s", exc.code, err[:200])
        return {"sent": False, "reason": f"http_{exc.code}", "detail": err[:200]}
    except Exception as exc:
        log.warning("Fonnte send failed: %s", exc)
        return {"sent": False, "reason": "network_error", "detail": str(exc)[:200]}


async def send_whatsapp(db: AsyncSession, target: str | None, message: str, *, force: bool = False) -> dict[str, Any]:
    """Send WA via Fonnte using saved settings (respects fonnte_enabled toggle unless force=True)."""
    if not target:
        return {"sent": False, "reason": "empty_target"}
    enabled = bool(await audit_service.get_setting(db, "fonnte_enabled", False))
    token = str(await audit_service.get_setting(db, "fonnte_token", "") or "").strip()
    if not force and not enabled:
        return {"sent": False, "reason": "disabled"}
    if not token:
        return {"sent": False, "reason": "not_configured"}
    return send_whatsapp_raw(token, target, message)
