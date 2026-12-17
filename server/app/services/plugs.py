"""Smart plug control (Sonoff/Tasmota) over the LAN.

A Tasmota plug on the unit's power line is the only way to actually turn a
PlayStation/TV *off* when the paid time runs out — the console itself has no
remote lock.  Tasmota firmware exposes plain HTTP on the LAN:

    GET http://<plug-ip>/cm?cmnd=Power%20On     (or "Power Off")

so no cloud account, no MQTT broker and no extra dependency is needed: a short
urllib call in a worker thread (httpx is a test-only dependency).  Any other
plug with an HTTP "Power On/Off" endpoint (e.g. Shelly with a tiny rewrite)
works the same way.
"""
from __future__ import annotations

import asyncio
import logging
import urllib.parse
import urllib.request
from typing import Any

from ..config import settings
from ..models import PC
from . import pcs as pc_service

log = logging.getLogger("warnet.plugs")


def normalize_plug_url(value: str | None) -> str | None:
    """Validate + clean a plug base URL typed by the cashier. Empty string = clear."""
    if value is None:
        return None
    url = value.strip()
    if not url:
        return None
    if not url.startswith(("http://", "https://")):
        raise ValueError("Plug URL must start with http:// (e.g. http://192.168.1.50)")
    return url.rstrip("/")


def tasmota_command_url(base_url: str, on: bool) -> str:
    return base_url + "/cm?" + urllib.parse.urlencode({"cmnd": "Power On" if on else "Power Off"})


async def set_plug(pc: PC, on: bool) -> tuple[bool, str]:
    """Switch the unit's plug relay and log the result. Never raises.

    Returns (ok, detail) so the caller can tell the dashboard what happened.
    """
    base = (pc.plug_url or "").strip().rstrip("/")
    if not base:
        return False, "no plug configured"
    url = tasmota_command_url(base, on)
    try:
        def _open() -> str:
            with urllib.request.urlopen(url, timeout=settings.plug_timeout_seconds) as response:
                return response.read(200).decode("utf-8", "replace")

        body = await asyncio.wait_for(asyncio.to_thread(_open), timeout=settings.plug_timeout_seconds + 1.0)
    except asyncio.TimeoutError:
        detail = f"timed out after {settings.plug_timeout_seconds:.0f}s"
        await _log(pc, on, False, detail)
        return False, detail
    except Exception as exc:  # unreachable plug, wrong IP, refused connection
        detail = str(exc) or exc.__class__.__name__
        await _log(pc, on, False, detail)
        return False, detail
    await _log(pc, on, True, body)
    return True, body


async def _log(pc: PC, on: bool, ok: bool, detail: str) -> None:
    event = "plug_on" if on else "plug_off"
    if not ok:
        event = "plug_error"
    await pc_service.record_event(
        pc.id, event, {"target": "on" if on else "off", "ok": ok, "plug": pc.plug_url, "detail": detail[:200]}
    )
    log.info("PC %s: plug %s -> %s (%s)", pc.id, "on" if on else "off", "ok" if ok else "failed", detail[:120])


async def handle_power_for_session(pc: PC, session_active: bool) -> dict[str, Any] | None:
    """Power policy for units with a plug: ON when a session runs, OFF when it ends.

    Called from the session service and the janitor. Agent units (pc) are left
    alone — their lock screen already handles the "time is up" moment.
    """
    if not pc.plug_url or pc_service.is_agent_unit(pc):
        return None
    ok, detail = await set_plug(pc, on=session_active)
    return {"ok": ok, "detail": detail}
