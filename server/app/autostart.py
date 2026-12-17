"""Start the server automatically after a reboot.

Windows: a Run key entry runs ``START-HERE.bat /boot`` whenever someone signs
in — the batch file re-checks everything (dependencies included), starts the
server minimised and opens the dashboard, exactly as a double-click would.
Linux/macOS: an ``@reboot`` line in the user's crontab starts the server
directly.

Commands (START-HERE.bat and setup.sh call them for you):

    python run.py install-autostart     make the server come back after a reboot
    python run.py remove-autostart      undo the above
    python run.py autostart-status      show whether it is installed
"""
from __future__ import annotations

import subprocess
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

from .config import SERVER_DIR

RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_VALUE = "WarnetServer"
CRON_MARK = "# warnet-server"


class AutostartError(Exception):
    """Auto-start could not be installed on this machine."""


@dataclass
class AutostartInfo:
    installed: bool = False
    method: str | None = None  # "run" (Windows Run key) or "cron" (@reboot line)
    command: str | None = None
    detail: str = ""

    def as_dict(self) -> dict:
        return asdict(self)


def start_here() -> Path:
    return SERVER_DIR.parent / "START-HERE.bat"


def run_key_command() -> str:
    """What the Run key runs: START-HERE.bat, minimised, in boot mode."""
    return f'cmd /c start "" /min "{start_here()}" /boot'


def cron_line() -> str:
    """The @reboot line for Linux/macOS. The trailing # mark makes the line
    recognisable; cron hands it to the shell, which ignores the comment."""
    venv_python = SERVER_DIR / ".venv" / "bin" / "python"
    log_file = SERVER_DIR / ".warnet-server.log"
    return f"{venv_python} {SERVER_DIR / 'run.py'} >> {log_file} 2>&1 {CRON_MARK}"


def undo_hint() -> str:
    if sys.platform == "win32":
        return "START-HERE.bat /remove-startup"
    return "./setup.sh --remove-startup"


def _run(command: list[str], stdin: str | None = None) -> tuple[int, str]:
    """Run a command without a console window; returns (exit code, output)."""
    try:
        result = subprocess.run(
            command,
            input=stdin,
            capture_output=True,
            text=True,
            encoding="oem" if sys.platform == "win32" else "utf-8",
            errors="replace",
            timeout=60,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return -1, str(exc)
    return result.returncode, (result.stderr or result.stdout or "").strip()


# --- Windows: the Run key ------------------------------------------------------


def _install_windows() -> AutostartInfo:
    if not start_here().is_file():
        raise AutostartError(f"START-HERE.bat was not found at {start_here()}")
    command = run_key_command()
    code, output = _run(
        ["reg", "add", f"HKCU\\{RUN_KEY}", "/v", RUN_VALUE, "/t", "REG_SZ", "/d", command, "/f"]
    )
    if code != 0:
        raise AutostartError(output or f"reg add exited with code {code}")
    return AutostartInfo(
        installed=True,
        method="run",
        command=command,
        detail="START-HERE.bat /boot runs at sign-in and brings the server back",
    )


def _remove_windows() -> AutostartInfo:
    code, _ = _run(["reg", "delete", f"HKCU\\{RUN_KEY}", "/v", RUN_VALUE, "/f"])
    return AutostartInfo(
        installed=code == 0,
        method="run" if code == 0 else None,
        detail="Run key entry removed" if code == 0 else "auto-start was not installed",
    )


def _status_windows() -> AutostartInfo:
    info = AutostartInfo(command=run_key_command())
    code, output = _run(["reg", "query", f"HKCU\\{RUN_KEY}", "/v", RUN_VALUE])
    if code == 0 and RUN_VALUE in output:
        info.installed, info.method = True, "run"
        info.detail = "installed: Run key entry (START-HERE.bat /boot at sign-in)"
    else:
        info.detail = "auto-start is not installed"
    return info


# --- Linux/macOS: the user's crontab -------------------------------------------


def _read_crontab() -> str:
    code, output = _run(["crontab", "-l"])
    return output if code == 0 else ""


def _write_crontab(content: str) -> None:
    code, output = _run(["crontab", "-"], stdin=content if content.endswith("\n") else content + "\n")
    if code != 0:
        raise AutostartError(output or f"crontab exited with code {code}")


def _cron_without_warnet(current: str) -> list[str]:
    return [line for line in current.splitlines() if CRON_MARK not in line]


def _install_cron() -> AutostartInfo:
    if not (SERVER_DIR / ".venv" / "bin" / "python").exists():
        raise AutostartError("run ./setup.sh first - the server environment is not there yet")
    lines = _cron_without_warnet(_read_crontab())
    lines.append("@reboot " + cron_line())
    try:
        _write_crontab("\n".join(lines) + "\n")
    except AutostartError:
        raise AutostartError(
            "the crontab could not be updated. Add this line yourself with 'crontab -e':\n"
            f"    @reboot {cron_line()}"
        ) from None
    return AutostartInfo(
        installed=True, method="cron", command=cron_line(), detail="@reboot line in the user's crontab"
    )


def _remove_cron() -> AutostartInfo:
    _write_crontab("\n".join(_cron_without_warnet(_read_crontab())) + "\n")
    return AutostartInfo(detail="@reboot line removed from the crontab")


def _status_cron() -> AutostartInfo:
    info = AutostartInfo(command=cron_line())
    if CRON_MARK in _read_crontab():
        info.installed, info.method = True, "cron"
        info.detail = "installed: @reboot line in the user's crontab"
    else:
        info.detail = "auto-start is not installed"
    return info


# --- dispatch -------------------------------------------------------------------


def install() -> AutostartInfo:
    """Install auto-start (Run key on Windows, @reboot crontab line elsewhere)."""
    return _install_windows() if sys.platform == "win32" else _install_cron()


def remove() -> AutostartInfo:
    """Remove it, whatever was installed."""
    return _remove_windows() if sys.platform == "win32" else _remove_cron()


def status() -> AutostartInfo:
    return _status_windows() if sys.platform == "win32" else _status_cron()
