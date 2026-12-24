"""Local LAN bridge for Toshiba/Hisense VIDAA OS (Linux) TVs.

VIDAA OS is Linux-based and cannot install Android APK (tv-agent).
This bridge polls the unit's cloud status from Supabase member-api and controls
power / HDMI input / TV Browser directly over MQTT-over-TLS (port 36669) using
the paired vidaa-control token. No Sonoff/Tasmota smart plug required.

Usage:
  python tools/vidaa_bridge.py --host 192.168.1.20 --mac BC:5C:17:A6:DD:02 --token fade53dd34037a9b --hdmi HDMI1
  python tools/vidaa_bridge.py --host 192.168.1.20 --mac BC:5C:17:A6:DD:02 --token fade53dd34037a9b --test-info
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.request
from vidaa import VidaaTV

DEFAULT_API = "https://dgmltfhweiisxadmvhpm.supabase.co/functions/v1/member-api"
DEFAULT_WEB = "https://premiumgaming.vercel.app"


def fetch_status(api_base: str, token: str, timeout: float = 5.0) -> dict | None:
    url = f"{api_base.rstrip('/')}/api/tv/{token}/status"
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            if resp.status == 200:
                return json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        print(f"[poll error] {exc}", flush=True)
    return None


def main() -> int:
    ap = argparse.ArgumentParser(description="VIDAA OS TV Billing Bridge (no APK / no smart plug)")
    ap.add_argument("--host", required=True, help="VIDAA TV IP address (e.g. 192.168.1.20)")
    ap.add_argument("--mac", required=True, help="VIDAA TV Wi-Fi MAC (e.g. BC:5C:17:A6:DD:02)")
    ap.add_argument("--brand", default="tos", help="VIDAA brand code (tos for Toshiba, his for Hisense)")
    ap.add_argument("--token", required=True, help="Unit tv_token from Premium Gaming dashboard")
    ap.add_argument("--hdmi", default="HDMI1", help="HDMI input where PS4/PS5 is connected (HDMI1/HDMI2/HDMI3)")
    ap.add_argument("--api-base", default=DEFAULT_API)
    ap.add_argument("--web-base", default=DEFAULT_WEB)
    ap.add_argument("--interval", type=float, default=5.0, help="Polling interval in seconds")
    ap.add_argument("--no-sleep", action="store_true", help="Do not power off TV on expiry")
    ap.add_argument("--test-info", action="store_true", help="Print TV info, sources, and exit")
    args = ap.parse_args()

    tv = VidaaTV(
        host=args.host,
        mac_address=args.mac,
        use_dynamic_auth=True,
        brand=args.brand,
        auto_detect_protocol=True,
        enable_persistence=True,
    )
    if not tv.connect() or not tv.is_authenticated():
        print("ERROR: failed to connect/authenticate with VIDAA TV. Pair first with vidaa-control.", file=sys.stderr)
        return 1

    if args.test_info:
        print("DEVICE_INFO:", tv.get_device_info())
        print("SOURCES:", tv.get_sources())
        print("VOLUME:", tv.get_volume())
        tv.disconnect()
        return 0

    qr_url = f"{args.web_base.rstrip('/')}/tv/{args.token}"
    print(f"[vidaa-bridge] watching {args.token} -> {args.host} ({args.hdmi}) | QR URL: {qr_url}", flush=True)
    prev_state: str | None = None

    try:
        while True:
            data = fetch_status(args.api_base, args.token)
            if data:
                state = str(data.get("layar", "siaga"))
                if state != prev_state:
                    unit = data.get("unit", args.token)
                    print(f"[state] {unit}: {prev_state} -> {state}", flush=True)
                    if state == "berjalan":
                        if not tv.is_on():
                            tv.power_on()
                            time.sleep(2.0)
                        tv.set_source(args.hdmi)
                        print(f"[action] switched {unit} to {args.hdmi}", flush=True)
                    elif prev_state == "berjalan" and state != "berjalan":
                        if not args.no_sleep:
                            tv.power_off()
                            print(f"[action] powered off {unit} (session ended)", flush=True)
                    prev_state = state
            time.sleep(args.interval)
    except KeyboardInterrupt:
        print("\n[vidaa-bridge] stopped.", flush=True)
    finally:
        tv.disconnect()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
