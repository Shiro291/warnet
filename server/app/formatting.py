"""Display helpers shared by REST, receipts and the admin WebSocket."""

from __future__ import annotations

from .config import settings


def format_money(amount: int) -> str:
    """'Rp 5.000' - symbol and thousands separator come from the server settings."""
    grouped = f"{int(amount):,}".replace(",", settings.currency_thousands_sep)
    return f"{settings.currency_symbol} {grouped}".strip()


def display_settings() -> dict:
    """Settings the dashboard needs to render (sent in the admin WS hello and /api/meta)."""
    return {
        "cafe_name": settings.cafe_name,
        "cafe_address": settings.cafe_address,
        "cafe_phone": settings.cafe_phone,
        "currency_symbol": settings.currency_symbol,
        "currency_thousands_sep": settings.currency_thousands_sep,
        "timezone": settings.timezone,
        "pricing_round_to": settings.pricing_round_to,
        "heartbeat_interval_seconds": settings.heartbeat_interval_seconds,
        "screenshot_interval_seconds": 5,
    }
