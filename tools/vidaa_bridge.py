"""Local LAN kiosk + billing bridge for Toshiba/Hisense VIDAA OS (Linux) TVs.

VIDAA OS is a locked-down Linux TV OS (cannot install Android APKs), so instead
of sideloading an APK this bridge runs Premium Gaming directly as a VIDAA web app
(appId=16, storeType=99) over MQTT-over-TLS (port 36669) using the paired token:
  - When status is "siaga" (idle): launches https://premiumgaming.vercel.app/tv/<token>
    and guards it so pressing Home/Netflix/YouTube snaps back to the QR lock screen.
  - When status is "berjalan" (playing): wakes TV if needed and switches to HDMI1 (or --hdmi).
  - When billing expires ("berjalan" -> "habis"): powers off TV automatically (no smart plug).

Usage:
  python tools/vidaa_bridge.py --host 192.168.1.20 --mac BC:5C:17:A6:DD:02 --token fade53dd34037a9b --hdmi HDMI1
  python tools/vidaa_bridge.py --host 192.168.1.20 --mac BC:5C:17:A6:DD:02 --token fade53dd34037a9b --open-qr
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


def launch_qr_app(tv: VidaaTV, qr_url: str) -> bool:
    app_dict = {
        "appId": "16",
        "name": "Premium Gaming",
        "url": qr_url,
        "urlType": 37,
        "storeType": 99,
    }
    return bool(tv.launch_app(app_dict))


def is_showing_qr(tv: VidaaTV, qr_url: str) -> bool:
    st = tv.get_state() or {}
    cur_url = str(st.get("url") or "").lower()
    cur_name = str(st.get("name") or "").lower()
    return ("premiumgaming.vercel.app" in cur_url) or ("premium gaming" in cur_name)


def main() -> int:
    ap = argparse.ArgumentParser(description="VIDAA OS TV Kiosk + Billing Bridge (no APK / no smart plug)")
    ap.add_argument("--host", required=True, help="VIDAA TV IP address (e.g. 192.168.1.20)")
    ap.add_argument("--mac", required=True, help="VIDAA TV Wi-Fi MAC (e.g. BC:5C:17:A6:DD:02)")
    ap.add_argument("--brand", default="tos", help="VIDAA brand code (tos for Toshiba, his for Hisense)")
    ap.add_argument("--token", required=True, help="Unit tv_token from Premium Gaming dashboard")
    ap.add_argument("--hdmi", default="HDMI1", help="HDMI input where PS4/PS5 is connected (HDMI1/HDMI2/HDMI3)")
    ap.add_argument("--api-base", default=DEFAULT_API)
    ap.add_argument("--web-base", default=DEFAULT_WEB)
    ap.add_argument("--interval", type=float, default=4.0, help="Polling interval in seconds")
    ap.add_argument("--no-sleep", action="store_true", help="Do not power off TV on expiry")
    ap.add_argument("--no-guard", action="store_true", help="Do not snap back to QR app if user exits while idle")
    ap.add_argument("--open-qr", action="store_true", help="Launch Premium Gaming QR screen once and exit")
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

    qr_url = f"{args.web_base.rstrip('/')}/tv/{args.token}"

    if args.test_info:
        print("DEVICE_INFO:", tv.get_device_info())
        print("STATE:", tv.get_state())
        print("SOURCES:", tv.get_sources())
        print("VOLUME:", tv.get_volume())
        tv.disconnect()
        return 0

    if args.open_qr:
        ok = launch_qr_app(tv, qr_url)
        print(f"OPEN_QR: {ok} -> {qr_url}", flush=True)
        tv.disconnect()
        return 0 if ok else 1

    print(f"[vidaa-bridge] watching {args.token} -> {args.host} ({args.hdmi}) | QR: {qr_url}", flush=True)
    prev_state: str | None = None

    try:
        while True:
            data = fetch_status(args.api_base, args.token)
            if data:
                state = str(data.get("layar", "siaga"))
                unit = data.get("unit", args.token)
                if state != prev_state:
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
                        else:
                            launch_qr_app(tv, qr_url)
                    else:
                        launch_qr_app(tv, qr_url)
                        print(f"[action] launched QR lock screen on {unit}", flush=True)
                    prev_state = state
                elif state == "siaga" and not args.no_guard and tv.is_on():
                    if not is_showing_qr(tv, qr_url):
                        launch_qr_app(tv, qr_url)
                        print(f"[guard] snapped {unit} back to QR lock screen", flush=True)
            time.sleep(args.interval)
    except KeyboardInterrupt:
        print("\n[vidaa-bridge] stopped.", flush=True)
    finally:
        tv.disconnect()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
