"""Start the agent automatically on Windows: a Scheduled Task triggered at logon.

Why a Scheduled Task and not a Windows service: the lock screen and the input hooks
only work inside the customer's desktop session, while services run in session 0,
which has no desktop.  The task also doubles as a watchdog: it repeats every 5
minutes, and Task Scheduler restarts the agent if it ends with an error.  A second
copy that is started while one is already running exits immediately (single instance).

Two registrations are tried, in this order:
1. the full task definition (XML) - "any user" when run elevated, otherwise the
   current user only.  Needs the rights to register tasks;
2. the per-user Run key (``HKCU\\...\\Run``) - always possible, but no watchdog.
"""
from __future__ import annotations

import logging
import os
import subprocess
import sys
import tempfile
import xml.sax.saxutils as saxutils
from dataclasses import asdict, dataclass
from pathlib import Path

log = logging.getLogger("warnet.agent.autostart")

TASK_NAME = "Warnet Agent"
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_VALUE = "WarnetAgent"
WATCHDOG_INTERVAL = "PT5M"  # start attempt every 5 minutes (exits at once if already running)
LOGON_DELAY = "PT15S"  # let the desktop settle before the lock screen appears

TASK_XML = """<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Warnet client agent: lock screen, timer and remote control for this PC.</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <Delay>{delay}</Delay>
      <Repetition>
        <Interval>{interval}</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      {principal}
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>{command}</Command>
      <WorkingDirectory>{working_dir}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"""


class AutostartError(Exception):
    """Auto-start could not be installed on this machine."""


@dataclass
class AutostartInfo:
    installed: bool = False
    method: str | None = None  # "task" (Scheduled Task with watchdog) or "run" (Run key)
    command: str | None = None
    detail: str = ""

    def as_dict(self) -> dict:
        return asdict(self)


def agent_command() -> tuple[str, str]:
    """(command, working directory) that starts this agent.

    A frozen build is started directly; when running from source the interpreter
    and ``run_agent.py`` are used.
    """
    if getattr(sys, "frozen", False):
        executable = Path(sys.executable).resolve()
        return f'"{executable}"', str(executable.parent)
    agent_dir = Path(__file__).resolve().parent.parent
    script = agent_dir / "run_agent.py"
    python = Path(sys.executable).resolve()
    return f'"{python}" "{script}"', str(agent_dir)


def build_task_xml(command: str, working_dir: str, user_sid: str | None = None) -> str:
    """Task definition.  Without a SID the logon trigger covers every user; with a
    SID it covers that user only (what a non-elevated install can register)."""
    # BUILTIN\Users as the group: the task runs in the desktop of whoever signs in
    principal = "<GroupId>S-1-5-32-545</GroupId>" if user_sid is None else f"<UserId>{saxutils.escape(user_sid)}</UserId>"
    return TASK_XML.format(
        delay=LOGON_DELAY,
        interval=WATCHDOG_INTERVAL,
        command=saxutils.escape(command),
        working_dir=saxutils.escape(working_dir),
        principal=principal,
    )


def _run(command: list[str]) -> tuple[int, str]:
    """Run a Windows command without a console window and return (exit code, output)."""
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="oem",
            errors="replace",
            timeout=60,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return -1, str(exc)
    return result.returncode, (result.stderr or result.stdout or "").strip()


def current_user_sid() -> str | None:
    code, output = _run(["whoami", "/user", "/fo", "csv", "/nh"])
    if code != 0 or "S-1-" not in output:
        return None
    return "S-1-" + output.split("S-1-", 1)[1].split('"')[0].rstrip(",\r\n ")


def is_elevated() -> bool:
    if sys.platform != "win32":
        return False
    try:
        import ctypes

        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def _install_task(command: str, working_dir: str) -> str:
    """Register the Scheduled Task; returns a detail line, raises AutostartError."""
    sid = None if is_elevated() else current_user_sid()
    definition = build_task_xml(command, working_dir, sid)
    handle, path = tempfile.mkstemp(prefix="warnet-task-", suffix=".xml")
    try:
        with os.fdopen(handle, "wb") as stream:  # schtasks only accepts UTF-16 for this declaration
            stream.write(definition.encode("utf-16"))
        code, output = _run(["schtasks", "/Create", "/TN", TASK_NAME, "/XML", path, "/F"])
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
    if code != 0:
        raise AutostartError(output or f"schtasks exited with code {code}")
    return "any user at logon, 5-minute watchdog" if sid is None else f"user {sid} at logon, 5-minute watchdog"


def _install_run_key(command: str) -> str:
    code, output = _run(["reg", "add", f"HKCU\\{RUN_KEY}", "/v", RUN_VALUE, "/t", "REG_SZ", "/d", command, "/f"])
    if code != 0:
        raise AutostartError(output or f"reg add exited with code {code}")
    return "current user at sign-in (Run key, no watchdog)"


def install(method: str = "auto") -> AutostartInfo:
    """Install auto-start. ``method``: auto | task | run."""
    if sys.platform != "win32":
        raise AutostartError("Auto-start is implemented for Windows only; on other systems run the agent from systemd (see docs).")
    command, working_dir = agent_command()
    info = AutostartInfo(command=command)
    errors: list[str] = []
    if method in ("auto", "task"):
        try:
            info.installed, info.method, info.detail = True, "task", _install_task(command, working_dir)
            return info
        except AutostartError as exc:
            errors.append(f"Scheduled Task: {exc}")
    if method in ("auto", "run"):
        try:
            info.installed, info.method, info.detail = True, "run", _install_run_key(command)
        except AutostartError as exc:
            errors.append(f"Run key: {exc}")
    if info.installed:
        for line in errors:
            log.warning("auto-start fallback - %s", line)
        return info
    raise AutostartError("; ".join(errors) or f"unknown auto-start method {method!r}")


def remove() -> AutostartInfo:
    """Remove the task and the Run key entry; whatever exists."""
    if sys.platform != "win32":
        return AutostartInfo(detail="auto-start is not supported on this platform")
    removed: list[str] = []
    code, _ = _run(["schtasks", "/Delete", "/TN", TASK_NAME, "/F"])
    if code == 0:
        removed.append("Scheduled Task")
    code, _ = _run(["reg", "delete", f"HKCU\\{RUN_KEY}", "/v", RUN_VALUE, "/f"])
    if code == 0:
        removed.append("Run key")
    return AutostartInfo(detail="removed: " + (", ".join(removed) if removed else "nothing was installed"))


def status() -> AutostartInfo:
    if sys.platform != "win32":
        return AutostartInfo(detail="auto-start is not supported on this platform (run the agent from systemd)")
    info = AutostartInfo()
    task_code, _ = _run(["schtasks", "/Query", "/TN", TASK_NAME])
    if task_code == 0:
        info.installed, info.method, info.detail = True, "task", f"Scheduled Task '{TASK_NAME}' is registered"
    run_code, output = _run(["reg", "query", f"HKCU\\{RUN_KEY}", "/v", RUN_VALUE])
    if run_code == 0:
        info.installed = True
        if info.method is None:
            info.method, info.detail = "run", "Run key entry (current user)"
        else:
            info.detail += " and the Run key entry"
    if not info.installed:
        info.detail = "auto-start is not installed"
    info.command = agent_command()[0]
    return info
