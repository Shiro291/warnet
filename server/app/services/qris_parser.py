"""Strict QRIS / bank notification parser to prevent false-positive auto-unlocks."""
from __future__ import annotations

import re

ALLOWED_PAYMENT_PACKAGES = frozenset({
    "com.gojek.gopaymerchant",
    "com.gojek.app",
    "id.dana.business",
    "id.dana",
    "com.bca",
    "id.co.bri.brimo",
    "com.shopee.id",
    "com.shopee.merchant",
    "com.ovo.merchant",
    "ovo.id",
    "id.co.bankmandiri.livin",
    "id.co.bni.mobile",
    "com.bni.wondr",
    "com.qris.merchant",
})

BLOCKED_PACKAGES = frozenset({
    "com.whatsapp",
    "com.whatsapp.w4b",
    "org.telegram.messenger",
    "com.google.android.apps.messaging",
    "com.instagram.android",
})

INCOMING_KEYWORDS = (
    "diterima",
    "pembayaran masuk",
    "berhasil diterima",
    "transfer masuk",
    "qris masuk",
    "dana masuk",
    "saldo masuk",
    "received",
    "payment received",
)

REJECT_KEYWORDS = (
    "gagal",
    "ditolak",
    "dibatalkan",
    "kadaluarsa",
    "expired",
    "keluar",
    "transfer ke",
    "kirim ke",
    "pembayaran ke",
    "menunggu pembayaran",
    "pending",
    "otp",
    "kode verifikasi",
)

AMOUNT_RE = re.compile(r"(?:rp\.?|idr)\s*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,9})(?:[.,]00)?", re.IGNORECASE)


def parse_payment_notification(package_name: str, title: str, text: str) -> tuple[int | None, str]:
    """Return (amount_int, reason). Returns (None, reason) if notification is not a valid incoming payment."""
    pkg = (package_name or "").strip().lower()
    if not pkg or pkg in BLOCKED_PACKAGES:
        return None, f"blocked_package:{pkg or 'empty'}"
    if pkg not in ALLOWED_PAYMENT_PACKAGES:
        return None, f"untrusted_package:{pkg}"

    combined = f"{title or ''} {text or ''}".strip()
    lower = combined.lower()

    for bad in REJECT_KEYWORDS:
        if bad in lower:
            return None, f"rejected_keyword:{bad}"

    if not any(good in lower for good in INCOMING_KEYWORDS):
        return None, "missing_incoming_keyword"

    matches = AMOUNT_RE.findall(combined)
    if not matches:
        return None, "no_currency_amount_found"

    # Parse Indonesian thousands separator (e.g. 10.147 or 10,147 -> 10147)
    raw_digits = re.sub(r"[.,]", "", matches[0])
    try:
        amount = int(raw_digits)
    except ValueError:
        return None, "invalid_amount_format"
    if amount < 1000:
        return None, "amount_too_small"
    return amount, "ok"
