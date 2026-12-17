"""Auto-start registration: what the commands write, and to where."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from app import autostart
from app.autostart import CRON_MARK, RUN_VALUE, AutostartError, cron_line, run_key_command

SERVER_DIR = Path(__file__).resolve().parents[1]


def test_run_key_command_points_at_start_here():
    command = run_key_command()
    assert command.startswith('cmd /c start "" /min "')
    assert command.endswith('START-HERE.bat" /boot')


def test_cron_line_shape():
    line = cron_line()
    assert line.startswith(str(SERVER_DIR / ".venv" / "bin" / "python"))
    assert str(SERVER_DIR / "run.py") in line
    assert line.endswith(CRON_MARK)  # shell ignores the trailing comment


def test_windows_install_writes_the_run_key(monkeypatch):
    monkeypatch.setattr(autostart.sys, "platform", "win32")
    calls = []

    def fake_run(command, stdin=None):
        calls.append((command, stdin))
        return 0, ""

    monkeypatch.setattr(autostart, "_run", fake_run)
    info = autostart.install()
    assert info.installed and info.method == "run"
    assert calls == [
        (
            ["reg", "add", f"HKCU\\{autostart.RUN_KEY}", "/v", RUN_VALUE,
             "/t", "REG_SZ", "/d", run_key_command(), "/f"],
            None,
        )
    ]


def test_windows_install_without_start_here(monkeypatch):
    monkeypatch.setattr(autostart.sys, "platform", "win32")
    monkeypatch.setattr(autostart, "start_here", lambda: Path("/nowhere/START-HERE.bat"))
    monkeypatch.setattr(autostart, "_run", lambda command, stdin=None: (0, ""))
    try:
        autostart.install()
        raise AssertionError("expected AutostartError")
    except AutostartError as exc:
        assert "START-HERE.bat" in str(exc)


def test_windows_remove_and_status(monkeypatch):
    monkeypatch.setattr(autostart.sys, "platform", "win32")
    calls = []

    def fake_run(command, stdin=None):
        calls.append(tuple(command))
        return (0, f"    {RUN_VALUE}    REG_SZ    whatever") if command[1] == "query" else (0, "")

    monkeypatch.setattr(autostart, "_run", fake_run)
    assert "removed" in autostart.remove().detail
    status = autostart.status()
    assert status.installed and status.method == "run"
    assert ("reg", "delete", f"HKCU\\{autostart.RUN_KEY}", "/v", RUN_VALUE, "/f") in calls
    assert ("reg", "query", f"HKCU\\{autostart.RUN_KEY}", "/v", RUN_VALUE) in calls


def make_cron(monkeypatch, initial=""):
    """A fake crontab: 'crontab -l' reads it, 'crontab -' writes it."""
    store = {"tab": initial}

    def fake_run(command, stdin=None):
        if command[:1] != ["crontab"]:
            return 0, ""
        if command[1] == "-l":
            return 0, store["tab"]
        if command[1] == "-":
            store["tab"] = stdin
            return 0, ""
        return 1, "unexpected crontab call"

    monkeypatch.setattr(autostart, "_run", fake_run)
    return store


def test_cron_install_is_idempotent_and_keeps_other_lines(monkeypatch):
    store = make_cron(monkeypatch, "0 9 * * * backup\n")
    monkeypatch.setattr(Path, "exists", lambda self: True)  # pretend the venv is there
    for _ in range(2):
        info = autostart.install()
        assert info.installed and info.method == "cron"
    lines = store["tab"].splitlines()
    assert lines[0] == "0 9 * * * backup"
    assert sum(CRON_MARK in line for line in lines) == 1
    assert store["tab"].count("@reboot") == 1
    # remove: the warnet line goes, the rest stays
    autostart.remove()
    assert store["tab"] == "0 9 * * * backup\n"


def test_cron_without_environment_says_so(monkeypatch):
    make_cron(monkeypatch)
    monkeypatch.setattr(Path, "exists", lambda self: False)
    try:
        autostart.install()
        raise AssertionError("expected AutostartError")
    except AutostartError as exc:
        assert "setup.sh" in str(exc)


def test_cron_missing_binary_prints_the_manual_line(monkeypatch):
    monkeypatch.setattr(autostart, "_run", lambda command, stdin=None: (-1, "crontab: not found"))
    monkeypatch.setattr(Path, "exists", lambda self: True)  # the venv is there; crontab is not
    try:
        autostart.install()
        raise AssertionError("expected AutostartError")
    except AutostartError as exc:
        assert "crontab -e" in str(exc) and "@reboot" in str(exc)


def test_run_py_dispatches_the_autostart_commands():
    result = subprocess.run(
        [sys.executable, "run.py", "autostart-status"],
        cwd=SERVER_DIR,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0
    assert result.stdout.strip()  # a status line, never silence
