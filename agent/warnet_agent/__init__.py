"""Warnet client agent - runs on every Windows PC in the cafe."""
from __future__ import annotations

import sys
from pathlib import Path

__version__ = "1.0.0"


def resource_path(name: str) -> Path:
    """Path of a file bundled with the agent (the window icon), also inside a PyInstaller build."""
    base = Path(getattr(sys, "_MEIPASS", "")) if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
    return base / name
