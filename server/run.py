"""Start the server: python run.py  (uses WARNET_HOST / WARNET_PORT, default 0.0.0.0:8000).

Also:
    python run.py install-autostart    the server comes back after a reboot
    python run.py remove-autostart     undo the above
    python run.py autostart-status     show whether auto-start is installed
"""
from __future__ import annotations

import sys

import uvicorn

from app.config import settings

AUTOSTART_COMMANDS = ("install-autostart", "remove-autostart", "autostart-status")


def _autostart_command() -> int:
    from app import autostart

    try:
        if sys.argv[1] == "install-autostart":
            info = autostart.install()
            print(f"[ok] auto-start installed - {info.detail}")
            print(f"     undo any time with: {autostart.undo_hint()}")
        elif sys.argv[1] == "remove-autostart":
            print(autostart.remove().detail)
        else:
            print(autostart.status().detail)
    except autostart.AutostartError as exc:
        print(f"auto-start failed: {exc}")
        return 1
    return 0


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1] in AUTOSTART_COMMANDS:
        return _autostart_command()
    uvicorn.run("app.main:app", host=settings.host, port=settings.port, log_level=settings.log_level.lower(), workers=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
