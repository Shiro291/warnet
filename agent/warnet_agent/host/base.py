"""Platform abstraction for the client agent.

Windows has the full kiosk feature set: input blocking, a lock screen that stays on
top, the Task Manager policy, active-window tracking, shutdown and auto-start.
Every other system gets ``PlatformBase``, whose methods are safe no-ops, so the
agent can still run and be tested headless elsewhere (Linux servers, CI, WSL).
"""
from __future__ import annotations

import logging
import os
import sys
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator


class PlatformError(Exception):
    """The requested OS operation could not be performed."""


@dataclass(frozen=True)
class Capabilities:
    input_block: bool = False
    foreground: bool = False
    task_manager_policy: bool = False
    click_through: bool = False
    shutdown: bool = False
    active_window: bool = False
    autostart: bool = False

    def as_dict(self) -> dict[str, bool]:
        return {
            "input_block": self.input_block,
            "foreground": self.foreground,
            "task_manager_policy": self.task_manager_policy,
            "click_through": self.click_through,
            "shutdown": self.shutdown,
            "active_window": self.active_window,
            "autostart": self.autostart,
        }


# .exe file name (lower case) -> the name the cashier recognises in the dashboard
KNOWN_APPS = {
    "chrome.exe": "Google Chrome",
    "msedge.exe": "Microsoft Edge",
    "firefox.exe": "Mozilla Firefox",
    "brave.exe": "Brave",
    "opera.exe": "Opera",
    "iexplore.exe": "Internet Explorer",
    "valorant-win64-shipping.exe": "VALORANT",
    "cs2.exe": "Counter-Strike 2",
    "csgo.exe": "Counter-Strike",
    "dota2.exe": "Dota 2",
    "league of legends.exe": "League of Legends",
    "leagueclient.exe": "League of Legends Client",
    "fortniteclient-win64-shipping.exe": "Fortnite",
    "robloxplayerbeta.exe": "Roblox",
    "genshinimpact.exe": "Genshin Impact",
    "starrail.exe": "Honkai: Star Rail",
    "pubg.exe": "PUBG",
    "overwatch.exe": "Overwatch",
    "eft.exe": "Escape from Tarkov",
    "gta5.exe": "Grand Theft Auto V",
    "minecraft.exe": "Minecraft",
    "steam.exe": "Steam",
    "steamwebhelper.exe": "Steam",
    "epicgameslauncher.exe": "Epic Games Launcher",
    "battle.net.exe": "Battle.net",
    "riotclientservices.exe": "Riot Client",
    "gog galaxy.exe": "GOG Galaxy",
    "spotify.exe": "Spotify",
    "discord.exe": "Discord",
    "whatsapp.exe": "WhatsApp",
    "telegram.exe": "Telegram",
    "zoom.exe": "Zoom",
    "teams.exe": "Microsoft Teams",
    "msteams.exe": "Microsoft Teams",
    "vlc.exe": "VLC media player",
    "mpv.exe": "mpv",
    "potplayermini64.exe": "PotPlayer",
    "potplayermini.exe": "PotPlayer",
    "mpc-hc.exe": "Media Player Classic",
    "mpc-hc64.exe": "Media Player Classic",
    "explorer.exe": "File Explorer",
    "notepad.exe": "Notepad",
    "code.exe": "Visual Studio Code",
    "winword.exe": "Microsoft Word",
    "excel.exe": "Microsoft Excel",
    "powerpnt.exe": "Microsoft PowerPoint",
    "outlook.exe": "Microsoft Outlook",
    "acrord32.exe": "Adobe Acrobat Reader",
    "photoshop.exe": "Adobe Photoshop",
    "cmd.exe": "Command Prompt",
    "powershell.exe": "Windows PowerShell",
    "pwsh.exe": "PowerShell",
    "taskmgr.exe": "Task Manager",
}


def friendly_app_name(exe_name: str | None) -> str | None:
    """Map a process file name to a display name; unknown programs keep their file name."""
    if not exe_name:
        return None
    return KNOWN_APPS.get(exe_name.lower(), exe_name)


class PlatformBase:
    name = "base"
    capabilities = Capabilities()

    # --- running programs ----------------------------------------------------
    def active_window(self) -> tuple[str | None, str | None]:
        """(window title, application name) of the foreground window."""
        return None, None

    # --- kiosk hardening ------------------------------------------------------
    def block_input(self) -> bool:
        """Swallow every keyboard and mouse event. True when the guard is active."""
        return False

    def unblock_input(self) -> None:
        return None

    def raise_foreground(self, hwnd: int) -> bool:
        return False

    def register_own_window(self, hwnd: int | None, owned: bool = True) -> None:
        """Remember a window of the agent itself (nothing to do where windows cannot be read)."""
        return None

    def window_handle(self, tk_window) -> int | None:
        """Native handle of a Tk toplevel (to raise it or change its style)."""
        try:
            return int(tk_window.winfo_id()) or None
        except Exception:
            return None

    def is_foreground(self, hwnd: int) -> bool | None:
        """True/False when it can be told whether `hwnd` is the foreground window; None = unknown."""
        return None

    def make_click_through(self, hwnd: int) -> bool:
        return False

    def set_task_manager_enabled(self, enabled: bool) -> bool:
        return False

    # --- screen / power -----------------------------------------------------
    def virtual_screen(self) -> tuple[int, int, int, int] | None:
        """(left, top, width, height) of the whole desktop."""
        return None

    def is_admin(self) -> bool:
        return bool(hasattr(os, "geteuid") and os.geteuid() == 0)

    def shutdown(self, delay_seconds: int = 0, restart: bool = False, message: str = "") -> None:
        raise PlatformError("Remote shutdown is only implemented for Windows.")

    def prepare_gui(self) -> None:
        """Process-wide settings that must be applied before a GUI is created."""
        return None

    # --- one agent per PC ---------------------------------------------------
    @contextmanager
    def single_instance(self, name: str, data_dir=None) -> Iterator[bool]:
        """Yields False when another instance already holds the lock.

        The base class uses a small lock file holding the process id; Windows uses a
        named mutex instead. A lock left behind by a crashed run is removed.
        """
        folder = Path(data_dir) if data_dir else Path(tempfile.gettempdir())
        lock_path = folder / f"{name}.lock"
        my_pid = os.getpid()
        acquired = False
        for _ in range(2):
            try:
                lock_path.parent.mkdir(parents=True, exist_ok=True)
                handle = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                try:
                    os.write(handle, str(my_pid).encode())
                finally:
                    os.close(handle)
                acquired = True
                break
            except FileExistsError:
                other_pid = _read_pid(lock_path)
                if other_pid == my_pid or (other_pid and _pid_alive(other_pid)):
                    break
                lock_path.unlink(missing_ok=True)
        try:
            yield acquired
        finally:
            if acquired:
                lock_path.unlink(missing_ok=True)


def _read_pid(lock_path: Path) -> int | None:
    try:
        return int(lock_path.read_text()[:16])
    except (OSError, ValueError):
        return None


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:  # PermissionError: a process of another user exists
        return True
    return True


def get_platform() -> PlatformBase:
    """The platform implementation for this operating system (created once)."""
    global _PLATFORM
    if _PLATFORM is None:
        if sys.platform == "win32":
            try:
                from .windows import WindowsPlatform

                _PLATFORM = WindowsPlatform()
            except Exception as exc:  # broken ctypes setup: keep the agent alive without kiosk features
                logging.getLogger("warnet.agent").error("Windows platform features unavailable: %s", exc)
                _PLATFORM = PlatformBase()
        else:
            _PLATFORM = PlatformBase()
    return _PLATFORM


_PLATFORM: PlatformBase | None = None
