"""The ready-made agent setup zip (the dashboard's Setup tab).

The zip contains the agent folder plus a pre-filled ``agent.cfg`` (this
server's address + the enrollment secret) and a one-click ``SETUP-AGENT.bat``,
so setting up a gaming PC needs no typing at all: extract the zip, double-click
SETUP-AGENT.bat, the PC appears in the grid.

Nothing is stored on disk: the zip is built on demand, in memory.
"""
from __future__ import annotations

import io
import ipaddress
import socket
import zipfile
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from .config import settings

EXE_NAME = "WarnetAgent.exe"
SETUP_BAT_NAME = "SETUP-AGENT.bat"
PACKAGE_NAME = "warnet-agent-setup.zip"

# folders of these names, at any depth, never go into the package
EXCLUDED_DIRS = {"__pycache__", ".venv", "venv", "dist", "build", ".pytest_cache", ".github-sync", ".git"}
EXCLUDED_SUFFIXES = (".pyc", ".log", ".pid")
# a runtime agent.cfg next to the agent folder is the operator's own; the
# package always gets a freshly generated one
EXCLUDED_NAMES = {"agent.cfg", PACKAGE_NAME}


def normalize_base_url(url: str | None) -> str | None:
    """Keep only scheme://host[:port]; None when it is not an http(s) address."""
    if not url:
        return None
    parts = urlsplit(url.strip())
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    return urlunsplit((parts.scheme, parts.netloc, "", "", "")).rstrip("/")


def lan_addresses() -> list[str]:
    """IPs of this machine on its networks, best guess first. Nothing is sent:
    a UDP "connect" only makes the kernel pick a route and report its address."""
    found: list[str] = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.settimeout(0)
            probe.connect(("192.0.2.1", 80))  # TEST-NET-1: a routed address, never delivered
            found.append(probe.getsockname()[0])
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, family=socket.AF_INET):
            ip = info[4][0]
            if ip not in found and not ip.startswith("127."):
                found.append(ip)
    except OSError:
        pass
    return [ip for ip in found if not ip.startswith("127.")]


def server_urls(request_base: str | None) -> list[str]:
    """Addresses a gaming PC can use to reach this server, best first.

    The address the dashboard itself is reached through comes first (the tunnel
    URL when hosted behind one, the LAN IP when opened directly) - unless it is
    a loopback address, which only works for a browser on the server PC and so
    yields to this machine's LAN IPs.
    """
    candidates: list[str] = [f"http://{ip}:{settings.port}" for ip in lan_addresses()]
    base = normalize_base_url(request_base)
    if base:
        host = urlsplit(base).hostname or ""
        try:
            is_loopback = ipaddress.ip_address(host).is_loopback
        except ValueError:
            is_loopback = False
        if is_loopback:
            candidates.append(base)  # only serves a browser on the server PC
        else:
            candidates.insert(0, base)
    candidates.append(f"http://{socket.gethostname().lower()}:{settings.port}")
    candidates.append(f"http://127.0.0.1:{settings.port}")
    urls: list[str] = []
    for url in candidates:
        url = normalize_base_url(url)
        if url and url not in urls:
            urls.append(url)
    return urls


def find_agent_exe(agent_dir: Path) -> Path | None:
    """WarnetAgent.exe the package can carry: next to install.bat, or from build.bat's dist."""
    for candidate in (agent_dir / EXE_NAME, agent_dir / "dist" / EXE_NAME):
        if candidate.is_file():
            return candidate
    return None


def _crlf(text: str) -> str:
    """Windows batch files and configs are safest with CRLF line endings."""
    return text.replace("\r\n", "\n").replace("\n", "\r\n")


def agent_cfg(server_url: str, secret: str) -> str:
    return _crlf(
        "; Warnet Agent configuration - written by the Warnet server.\n"
        "; The address and the secret below belong to this warnet; all other\n"
        "; values are the defaults (every setting: agent.cfg.example).\n"
        "\n"
        "[server]\n"
        f"url = {server_url}\n"
        f"secret = {secret}\n"
        "\n"
        "[agent]\n"
        "; empty = this computer's name\n"
        "pc_name =\n"
        "heartbeat_interval = 5\n"
        "\n"
        "[screenshot]\n"
        "max_width = 1024\n"
        "quality = 40\n"
    )


def setup_bat() -> str:
    """The one-click entry on the gaming PC: install silently with the agent.cfg in the zip."""
    return _crlf(
        "@echo off\n"
        "setlocal\n"
        "rem  Warnet agent ONE-CLICK setup. The agent.cfg next to this file already\n"
        "rem  has this warnet's server address and enrollment secret - no typing.\n"
        "rem\n"
        "rem  WarnetAgent.exe sits next to this file when the server had one; without\n"
        "rem  it, build it once on any Windows PC: open this folder, run build.bat,\n"
        "rem  then run this file again.\n"
        "cd /d \"%~dp0\"\n"
        "if not exist \"WarnetAgent.exe\" if not exist \"dist\\WarnetAgent.exe\" goto :noexe\n"
        "call \"%~dp0install.bat\" /S\n"
        "exit /b %errorlevel%\n"
        "\n"
        ":noexe\n"
        "echo.\n"
        "echo WarnetAgent.exe was not found next to this file.\n"
        "echo Build it once on any Windows PC: open this folder and run build.bat,\n"
        "echo then run this file again. An existing WarnetAgent.exe also works:\n"
        "echo just copy it next to this file.\n"
        "echo.\n"
        "pause\n"
        "exit /b 1\n"
    )


def build_agent_package(agent_dir: Path, server_url: str, secret: str) -> bytes:
    """The zip a gaming PC needs: the agent folder + generated agent.cfg and SETUP-AGENT.bat."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(agent_dir.rglob("*")):
            if path.is_dir():
                continue
            rel = path.relative_to(agent_dir)
            if any(part in EXCLUDED_DIRS for part in rel.parts):
                continue
            if rel.name in EXCLUDED_NAMES or rel.suffix in EXCLUDED_SUFFIXES:
                continue
            zf.write(path, rel.as_posix())
        zf.writestr("agent.cfg", agent_cfg(server_url, secret))
        zf.writestr(SETUP_BAT_NAME, setup_bat())
        exe = find_agent_exe(agent_dir)
        if exe is not None:
            zf.write(exe, EXE_NAME)  # install.bat finds it next to itself
    return buffer.getvalue()
