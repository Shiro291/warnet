"""Logging: a rotating file in the agent's data folder plus stderr.

A PyInstaller ``--windowed`` build has no console (``sys.stderr`` is None), so the
file log is the only place to look when something goes wrong on a customer PC.
"""
from __future__ import annotations

import logging
import logging.handlers
import sys
from pathlib import Path

LOG_FILENAME = "agent.log"
MAX_BYTES = 1_000_000
BACKUP_COUNT = 3
FORMAT = "%(asctime)s %(levelname)-7s %(name)s: %(message)s"

# third-party libraries that would otherwise flood the log at INFO level
QUIET_LOGGERS = ("websockets", "asyncio")


def eprint(message: str) -> None:
    """Print to stderr; harmless in a windowed build, where there is no console."""
    stream = sys.stderr
    if stream is not None:
        try:
            print(message, file=stream)
        except Exception:
            pass


def setup_logging(data_dir: Path, level: str = "INFO") -> logging.Logger:
    """(Re)configure the root logger. Always returns, even if the log file cannot be created."""
    root = logging.getLogger()
    root.setLevel(logging.DEBUG)
    root.handlers.clear()

    formatter = logging.Formatter(FORMAT)
    try:
        data_dir.mkdir(parents=True, exist_ok=True)
        file_handler = logging.handlers.RotatingFileHandler(
            data_dir / LOG_FILENAME, maxBytes=MAX_BYTES, backupCount=BACKUP_COUNT, encoding="utf-8"
        )
        file_handler.setFormatter(formatter)
        file_handler.setLevel(logging.DEBUG)
        root.addHandler(file_handler)
    except OSError as exc:  # read-only or unwritable data folder: keep running with stderr only
        file_handler = None
        eprint(f"warnet-agent: cannot write the log file in {data_dir}: {exc}")

    if sys.stderr is not None:
        stream_handler = logging.StreamHandler(sys.stderr)
        stream_handler.setFormatter(formatter)
        stream_handler.setLevel(logging.DEBUG)
        root.addHandler(stream_handler)

    resolved = getattr(logging, str(level).upper(), None)
    if not isinstance(resolved, int):
        resolved = logging.INFO
    for handler in root.handlers:
        handler.setLevel(resolved)
    for name in QUIET_LOGGERS:
        logging.getLogger(name).setLevel(max(resolved, logging.WARNING))
    return logging.getLogger("warnet.agent")
