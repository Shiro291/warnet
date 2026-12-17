"""Agent configuration.

Precedence (highest first): command line > environment (WARNET_AGENT_*) >
agent.cfg > defaults.  agent.cfg is looked up next to the .exe (or the source
folder), in the working directory and in the shared app data folder.
"""
from __future__ import annotations

import configparser
import os
import socket
import sys
from dataclasses import dataclass, replace
from pathlib import Path

from .logutil import eprint

IS_WINDOWS = sys.platform == "win32"
APP_DIR_NAME = "WarnetAgent"
DEFAULT_SERVER_URL = "http://192.168.1.10:8000"
CONFIG_FILENAME = "agent.cfg"


def app_data_dir() -> Path:
    """%ProgramData%\\WarnetAgent on Windows (shared by every Windows account on the PC)."""
    if IS_WINDOWS:
        base = Path(os.environ.get("PROGRAMDATA") or Path(os.environ.get("SystemDrive", "C:/")) / "ProgramData")
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return base / APP_DIR_NAME


def fallback_data_dir() -> Path:
    """Per-user folder used when the shared app data folder cannot be written
    (a standard account on a locked-down PC)."""
    if IS_WINDOWS:
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return base / APP_DIR_NAME


def writable(path: Path) -> bool:
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / ".write-test"
        probe.touch()
        probe.unlink()
        return True
    except OSError:
        return False


def executable_dir() -> Path:
    if getattr(sys, "frozen", False):  # PyInstaller build
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def default_config_candidates() -> list[Path]:
    return [
        Path.cwd() / CONFIG_FILENAME,
        executable_dir() / CONFIG_FILENAME,
        app_data_dir() / CONFIG_FILENAME,
    ]


def find_config_file(explicit: str | None) -> Path | None:
    if explicit:
        path = Path(explicit).expanduser()
        if not path.is_file():
            raise FileNotFoundError(f"Config file not found: {path}")
        return path
    for candidate in default_config_candidates():
        if candidate.is_file():
            return candidate
    return None


def _to_bool(value: str | None, default: bool = False) -> bool:
    if value is None or value == "":
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


def _to_number(value: str | None, default: float) -> float:
    try:
        return float(value) if value not in (None, "") else default
    except ValueError:
        return default


@dataclass
class AgentConfig:
    server_url: str = DEFAULT_SERVER_URL
    secret: str = ""  # enrollment secret shared with the server (only used until a token is issued)
    pc_name: str = ""  # empty = Windows computer name
    heartbeat_interval: float = 5.0
    headless: bool = False  # no lock screen (testing / servers without a desktop)
    data_dir: Path = app_data_dir()  # log, token, local state
    disable_task_manager_when_locked: bool = False  # opt-in kiosk hardening
    show_time_overlay: bool = True  # floating "time left" widget during a session
    screenshot_max_width: int = 1024
    screenshot_quality: int = 40
    screenshot_min_interval_ms: int = 1000  # rate limit for remote-view captures
    log_level: str = "INFO"
    config_path: Path | None = None  # the file that was loaded, if any

    @property
    def base_url(self) -> str:
        base = self.server_url.strip().rstrip("/")
        return base if "://" in base else "http://" + base

    @property
    def ws_url(self) -> str:
        """The agent WebSocket endpoint of the server (http -> ws, https -> wss)."""
        if self.base_url.startswith("https://"):
            return "wss://" + self.base_url[len("https://"):] + "/api/ws/agent"
        if self.base_url.startswith("http://"):
            return "ws://" + self.base_url[len("http://"):] + "/api/ws/agent"
        return self.base_url + "/api/ws/agent"

    @property
    def health_url(self) -> str:
        return self.base_url + "/api/health"

    @property
    def identity(self) -> str:
        """Name the PC is known by on the server."""
        name = self.pc_name.strip()
        if not name:
            name = os.environ.get("COMPUTERNAME") or socket.gethostname()
        return name.strip()[:64]

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)

    def public(self) -> dict:
        """Config values that are safe to log (never the secret)."""
        return {
            "server_url": self.server_url,
            "pc_name": self.identity,
            "heartbeat_interval": self.heartbeat_interval,
            "headless": self.headless,
            "secret_configured": bool(self.secret),
            "data_dir": str(self.data_dir),
            "config_path": str(self.config_path) if self.config_path else None,
        }


def _from_file(config: AgentConfig, path: Path | None) -> AgentConfig:
    if path is None:
        return config
    parser = configparser.ConfigParser(interpolation=None)
    parser.read(path, encoding="utf-8")
    if parser.has_section("server"):
        config.server_url = parser.get("server", "url", fallback=config.server_url)
        config.secret = parser.get("secret", fallback=config.secret)
    if parser.has_section("agent"):
        agent = parser["agent"]
        config.pc_name = agent.get("pc_name", config.pc_name)
        config.heartbeat_interval = _to_number(agent.get("heartbeat_interval"), config.heartbeat_interval)
        config.headless = _to_bool(agent.get("headless"), config.headless)
        if agent.get("data_dir"):
            config.data_dir = Path(agent["data_dir"]).expanduser()
        config.disable_task_manager_when_locked = _to_bool(
            agent.get("disable_task_manager_when_locked"), config.disable_task_manager_when_locked
        )
        config.show_time_overlay = _to_bool(agent.get("show_time_overlay"), config.show_time_overlay)
        config.log_level = agent.get("log_level", config.log_level)
    if parser.has_section("screenshot"):
        shot = parser["screenshot"]
        config.screenshot_max_width = int(_to_number(shot.get("max_width"), config.screenshot_max_width))
        config.screenshot_quality = int(_to_number(shot.get("quality"), config.screenshot_quality))
        config.screenshot_min_interval_ms = int(
            _to_number(shot.get("min_interval_ms"), config.screenshot_min_interval_ms)
        )
    config.config_path = path
    return config


def _from_env(config: AgentConfig) -> AgentConfig:
    env = os.environ
    config.server_url = env.get("WARNET_AGENT_SERVER_URL", config.server_url)
    config.secret = env.get("WARNET_AGENT_SECRET", config.secret)
    config.pc_name = env.get("WARNET_AGENT_PC_NAME", config.pc_name)
    config.heartbeat_interval = _to_number(env.get("WARNET_AGENT_HEARTBEAT"), config.heartbeat_interval)
    config.headless = _to_bool(env.get("WARNET_AGENT_HEADLESS"), config.headless)
    config.log_level = env.get("WARNET_AGENT_LOG_LEVEL", config.log_level)
    if env.get("WARNET_AGENT_DATA_DIR"):
        config.data_dir = Path(env["WARNET_AGENT_DATA_DIR"]).expanduser()
    return config


def _from_args(config: AgentConfig, args) -> AgentConfig:
    if getattr(args, "server", None):
        config.server_url = args.server
    if getattr(args, "secret", None):
        config.secret = args.secret
    if getattr(args, "pc_name", None):
        config.pc_name = args.pc_name
    if getattr(args, "heartbeat", None):
        config.heartbeat_interval = float(args.heartbeat)
    if getattr(args, "headless", False):
        config.headless = True
    if getattr(args, "no_overlay", False):
        config.show_time_overlay = False
    if getattr(args, "data_dir", None):
        config.data_dir = Path(args.data_dir).expanduser()
    if getattr(args, "log_level", None):
        config.log_level = args.log_level
    return config


def load_config(args=None) -> AgentConfig:
    """Build the effective configuration from file, environment and command line."""
    path = find_config_file(getattr(args, "config", None))
    config = _from_args(_from_env(_from_file(AgentConfig(), path)), args)
    config.heartbeat_interval = max(1.0, min(60.0, config.heartbeat_interval))
    config.screenshot_max_width = int(max(320, min(1920, config.screenshot_max_width)))
    config.screenshot_quality = int(max(10, min(90, config.screenshot_quality)))
    if not writable(config.data_dir):
        if config.data_dir != app_data_dir():
            raise PermissionError(f"The data folder is not writable: {config.data_dir}")
        # the default shared folder is not writable for this account: keep the agent working
        # with a per-user one (the session state is then not shared with other Windows accounts)
        config.data_dir = fallback_data_dir()
        if not writable(config.data_dir):
            raise PermissionError(f"The data folder is not writable: {config.data_dir}")
        eprint(f"warnet-agent: {app_data_dir()} is not writable, using {config.data_dir} instead")
    config.ensure_dirs()
    return config


def with_overrides(config: AgentConfig, **changes) -> AgentConfig:
    """Return a copy with some values replaced (used by tests / doctor)."""
    return replace(config, **changes)
