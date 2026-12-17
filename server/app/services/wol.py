"""Pure-Python Wake-on-LAN magic packet sender (UDP port 9)."""
from __future__ import annotations

import re
import socket


def send_magic_packet(mac_address: str, broadcast: str = "255.255.255.255", port: int = 9) -> bool:
    cleaned = re.sub(r"[^0-9a-fA-F]", "", mac_address or "")
    if len(cleaned) != 12:
        return False
    mac_bytes = bytes.fromhex(cleaned)
    packet = b"\xff" * 6 + mac_bytes * 16
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.sendto(packet, (broadcast, port))
    return True
