"""EMVCo QRIS static-to-dynamic payload converter (CRC-16/CCITT-FALSE)."""
from __future__ import annotations

DEFAULT_QRIS_MERCHANT = "PREMIUM GAMING - GAME"
DEFAULT_QRIS_NMID = "ID1026670759228"
DEFAULT_QRIS_STATIC = (
    "00020101021126610016ID.CO.SHOPEE.WWW01189360091800245327800208245327800303UMI"
    "51440014ID.CO.QRIS.WWW0215ID10266707592280303UMI5204581653033605802ID"
    "5914Premium Gaming6013JAKARTA PUSAT61051061062070703A01630446A4"
)


def crc16_ccitt(data: str) -> str:
    """Compute CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) as 4 uppercase hex digits."""
    crc = 0xFFFF
    for ch in data.encode("ascii"):
        crc ^= ch << 8
        for _ in range(8):
            if crc & 0x8000:
                crc = ((crc << 1) ^ 0x1021) & 0xFFFF
            else:
                crc = (crc << 1) & 0xFFFF
    return f"{crc:04X}"


def _parse_tlv(payload: str) -> list[tuple[str, str]]:
    items: list[tuple[str, str]] = []
    i = 0
    n = len(payload)
    while i + 4 <= n:
        tag = payload[i : i + 2]
        length_str = payload[i + 2 : i + 4]
        if not length_str.isdigit():
            break
        length = int(length_str)
        val = payload[i + 4 : i + 4 + length]
        if len(val) != length:
            break
        items.append((tag, val))
        i += 4 + length
    return items


def build_dynamic_qris(static_payload: str | None = None, amount: int | None = None, mode: str = "hybrid") -> str:
    """Return a valid EMVCo QRIS string with exact IDR amount (Tag 54) when amount > 0.

    Default mode="hybrid" keeps Tag 01=11 (static) + Tag 54 (amount) + CRC-16 so ShopeePay
    auto-fills the exact amount without rejecting it as an expired dynamic order.
    Use mode="dynamic" for Tag 01=12, or mode="static" to omit Tag 54.
    """
    base = (static_payload or DEFAULT_QRIS_STATIC).strip()
    if not base:
        base = DEFAULT_QRIS_STATIC
    if not amount or int(amount) <= 0 or mode == "static":
        return base

    amt_str = str(int(amount))
    entries = [(t, v) for (t, v) in _parse_tlv(base) if t not in ("54", "63")]
    if not entries:
        return base

    out: list[tuple[str, str]] = []
    inserted_54 = False
    for tag, val in entries:
        if tag == "01":
            # hybrid keeps 11 (verified working on ShopeePay); dynamic uses 12
            out.append(("01", "12" if mode == "dynamic" else "11"))
            continue
        out.append((tag, val))
        if tag == "53" and not inserted_54:
            out.append(("54", amt_str))
            inserted_54 = True
    if not inserted_54:
        out.append(("54", amt_str))

    body = "".join(f"{tag}{len(val):02d}{val}" for tag, val in out) + "6304"
    return body + crc16_ccitt(body)
