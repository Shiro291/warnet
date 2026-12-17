"""Command line of the agent.

    python run_agent.py                      run the agent (the default command)
    python run_agent.py doctor               configuration, server, data folder, auto-start
    python run_agent.py install-autostart    [--method auto|task|run]
    python run_agent.py autostart-status
    python run_agent.py remove-autostart

Options of the ``run`` command may stand alone (``warnet-agent.exe --headless``);
for the other commands they go after the command (``warnet-agent.exe doctor --config C:\\x.cfg``).
"""
from __future__ import annotations

import argparse
import json
import logging
import sys
import urllib.error
import urllib.request

from . import __version__, autostart
from .config import AgentConfig, load_config, writable
from .host.base import get_platform
from .identity import TokenStore
from .logutil import eprint, setup_logging
from .state import AgentState

log = logging.getLogger("warnet.agent")

EXIT_OK = 0
EXIT_ERROR = 1
INSTANCE_NAME = "WarnetAgent"
HEALTH_TIMEOUT_SECONDS = 5.0
LOG_TAIL_LINES = 8

COMMANDS = {
    "doctor": "check the configuration, the server, the data folder and auto-start",
    "install-autostart": "make the agent start by itself when Windows starts",
    "autostart-status": "show whether and how auto-start is installed",
    "remove-autostart": "remove the auto-start registration",
}


def _add_common(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--config",
        metavar="FILE",
        help="agent.cfg to load (default: search the working directory, the program folder and the shared app data folder)",
    )
    parser.add_argument("--server", metavar="URL", help="server base URL, e.g. http://192.168.1.10:8000")
    parser.add_argument("--secret", help="enrollment secret (needed only until the server has issued a token)")
    parser.add_argument("--pc-name", help="name of this PC on the server (default: the Windows computer name)")
    parser.add_argument("--heartbeat", type=float, metavar="SECONDS", help="heartbeat interval, 1-60 (default 5)")
    parser.add_argument(
        "--headless", action="store_true", help="no lock screen and no input block (testing, machines without a desktop)"
    )
    parser.add_argument("--no-overlay", action="store_true", help="do not show the floating time-left widget")
    parser.add_argument(
        "--data-dir", metavar="DIR", help="folder for log, token and saved session (default: %%ProgramData%%\\WarnetAgent)"
    )
    parser.add_argument(
        "--log-level", choices=("DEBUG", "INFO", "WARNING", "ERROR"), help="log level (default INFO)"
    )


def build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    _add_common(common)
    parser = argparse.ArgumentParser(
        prog="warnet-agent",
        parents=[common],
        description="Warnet client agent: lock screen, countdown and remote control for one PC.",
    )
    parser.add_argument("--version", action="version", version=f"warnet-agent {__version__}")
    subparsers = parser.add_subparsers(dest="command")
    for name, text in COMMANDS.items():
        sub = subparsers.add_parser(name, parents=[common], help=text)
        if name == "install-autostart":
            sub.add_argument(
                "--method",
                choices=("auto", "task", "run"),
                default="auto",
                help="auto (default): Scheduled Task with watchdog, Run key as fallback; task or run: force one",
            )
    return parser


def _print(payload: dict) -> None:
    print(json.dumps(payload, indent=2, ensure_ascii=False))


def check_server(config: AgentConfig) -> tuple[str, str]:
    """(status, detail) for the doctor report: is the server there and is it ours?"""
    try:
        with urllib.request.urlopen(config.health_url, timeout=HEALTH_TIMEOUT_SECONDS) as response:
            payload = json.loads(response.read(65536).decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return "WARN", f"{config.health_url} answered {exc.code}: is the URL the Warnet server's?"
    except (urllib.error.URLError, OSError, ValueError) as exc:
        reason = getattr(exc, "reason", exc)
        return "FAIL", f"{config.health_url} is not reachable ({reason})"
    return (
        "OK ",
        f"{config.base_url} is Warnet server v{payload.get('version')}, "
        f"{payload.get('pcs_online')} of {payload.get('pcs_total')} PCs online",
    )


def _log_tail(path, lines: int) -> list[str]:
    try:
        with open(path, encoding="utf-8", errors="replace") as stream:
            return [line.rstrip() for line in stream][-lines:]
    except OSError:
        return []


def doctor(config: AgentConfig) -> int:
    """Everything a technician needs when a PC will not come online, in one report."""
    host = get_platform()
    failures = 0
    warnings = 0

    def line(status: str, name: str, detail: str) -> None:
        nonlocal failures, warnings
        failures += status == "FAIL"
        warnings += status == "WARN"
        print(f"[{status}] {name}: {detail}")

    print(f"Warnet Agent v{__version__} - doctor ({host.name})")
    supported = ", ".join(name for name, value in host.capabilities.as_dict().items() if value) or "none"
    line("OK ", "platform", f"{host.name}; supported here: {supported}")
    line("OK ", "config", json.dumps(config.public(), ensure_ascii=False))
    line("OK " if writable(config.data_dir) else "FAIL", "data folder", str(config.data_dir))
    token = TokenStore(config.data_dir).load()
    if token:
        line("OK ", "identity", f"{config.identity} (token file present)")
    elif config.secret:
        line("OK ", "identity", f"{config.identity} (enrols with the shared secret)")
    else:
        line(
            "WARN",
            "identity",
            f"{config.identity}: no token and no secret configured - set 'secret' in agent.cfg or use --secret",
        )
    status, detail = check_server(config)
    line(status, "server", detail)
    if status == "OK " and not (token or config.secret):
        line("WARN", "server", "reachable, but the WebSocket will be refused without a token or secret")
    info = autostart.status()
    line("OK " if info.installed else "WARN", "auto-start", info.detail)
    tail = _log_tail(config.data_dir / "agent.log", LOG_TAIL_LINES)
    if tail:
        print(f"--- last {len(tail)} lines of {config.data_dir / 'agent.log'} ---")
        for entry in tail:
            print(f"  {entry}")
    print(f"result: {'PASS' if failures == 0 else 'FAIL'} ({failures} failed, {warnings} warnings)")
    return EXIT_OK if failures == 0 else EXIT_ERROR


def _serve(config: AgentConfig, logger: logging.Logger, host) -> int:
    state = AgentState(config.data_dir, config.identity)
    state.server_url = config.server_url
    restored = state.restore() is not None
    # Fail closed: the PC is locked until the server confirms a session, unless the previous
    # run left one whose paid time has not run out (the server decides as soon as it is back).
    state.set_locked(not restored, "" if restored else "startup", "")
    from .client import AgentClient
    from .ui import create_ui

    ui = create_ui(config, state, host)
    kiosk = not config.headless and ui.name != "headless"
    if not kiosk and not config.headless:
        logger.error("running without a lock screen: the keyboard and mouse are NOT blocked on this PC")
    client = AgentClient(config, state, ui, host, TokenStore(config.data_dir), kiosk=kiosk)
    try:
        client.startup_policy(restored)
        client.start()
        ui.run()
    except KeyboardInterrupt:
        logger.info("stopped by the user")
    finally:
        ui.quit()
        client.stop()  # also hands the keyboard and mouse back
        ui.close()
        if config.disable_task_manager_when_locked:
            host.set_task_manager_enabled(True)  # never leave Task Manager disabled
        logger.info("Warnet Agent stopped")
    return EXIT_OK


def run_agent(args) -> int:
    config = load_config(args)
    logger = setup_logging(config.data_dir, config.log_level)
    logger.info("Warnet Agent v%s starting %s", __version__, json.dumps(config.public(), ensure_ascii=False))
    host = get_platform()
    with host.single_instance(INSTANCE_NAME, config.data_dir) as primary:
        if not primary:
            # The 5-minute watchdog of the Scheduled Task starts this copy while the real
            # agent is running: exit quietly with code 0 so nothing gets restarted.
            logger.info("another copy of the agent is already running: exiting")
            return EXIT_OK
        return _serve(config, logger, host)


def attach_parent_console() -> None:
    """Let the diagnostic commands write into the console they were typed in.

    A ``--windowed`` build has no console of its own (its output goes nowhere), so the
    console of the parent process (cmd.exe, PowerShell) is attached here.  Started by a
    double-click there is no console to attach and the report only goes to the log.
    """
    if sys.platform != "win32":
        return
    try:
        sys.stdout.fileno()  # a real console or pipe: nothing to do
        return
    except (AttributeError, OSError, ValueError):
        pass
    try:
        import ctypes

        if ctypes.windll.kernel32.AttachConsole(-1):  # ATTACH_PARENT_PROCESS
            sys.stdout = open("CONOUT$", "w", encoding="oem", errors="replace", buffering=1)
            sys.stderr = open("CONOUT$", "w", encoding="oem", errors="replace", buffering=1)
    except Exception:
        pass


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    command = args.command or "run"
    if command != "run":
        attach_parent_console()
    try:
        if command == "run":
            return run_agent(args)
        config = load_config(args)
        setup_logging(config.data_dir, config.log_level)
        if command == "doctor":
            return doctor(config)
        if command == "install-autostart":
            _print(autostart.install(args.method).as_dict())
        elif command == "remove-autostart":
            info = autostart.remove()
            # The agent is being taken off this PC: never leave Task Manager disabled
            if get_platform().set_task_manager_enabled(True):
                log.info("Task Manager policy restored (enabled)")
            _print(info.as_dict())
        else:
            _print(autostart.status().as_dict())
        return EXIT_OK
    except KeyboardInterrupt:
        return 130
    except (OSError, ValueError, autostart.AutostartError) as exc:
        eprint(f"warnet-agent: {exc}")
        return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
