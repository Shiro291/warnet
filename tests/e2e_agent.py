"""End-to-end test of the whole system on this machine:

    a real uvicorn server  +  real agents (headless, real WebSocket protocol)  +  the REST API

Starts the server as a child process with a scratch data folder, starts three agents
(two headless, one under Xvfb so that screen capture works), and drives every flow the
cafe uses: enrolment, start, add time, lock, ping, screenshot, expiry, offline detection,
reconnect (with and without a saved session), server restart, wrong secret, shutdown.

    python tests/e2e_agent.py        (run from the warnet-management-system folder)

Exit code 0 = every check passed.  The scratch folder with all logs is kept (as e2e-*)
in the folder named by WARNET_TEST_TMP, by default the system temp folder, when
something fails and removed on success.  Needs no browser; on Linux an Xvfb
binary for the screenshot test.  About six minutes.
"""
from __future__ import annotations

import asyncio
import io
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent  # the warnet-management-system folder
SERVER = ROOT / "server"
AGENT = ROOT / "agent"
PYTHON = sys.executable
SCRATCH_PARENT = Path(os.environ.get("WARNET_TEST_TMP") or tempfile.gettempdir())

ADMIN_USER = "admin"
ADMIN_PASSWORD = "e2e-password-1"
SECRET = "e2e-enroll-secret"


class AgentHandle:
    def __init__(self, name: str, command: list[str], log_path: Path, env: dict) -> None:
        self.name = name
        self.command = command
        self.log_path = log_path
        self.env = env
        self.process: subprocess.Popen | None = None
        self.log_file = None

    def start(self) -> None:
        self.log_file = open(self.log_path, "ab")
        # own process group: xvfb-run, Xvfb and the agent are stopped together, nothing else
        self.process = subprocess.Popen(
            self.command, cwd=AGENT, env=self.env, stdout=self.log_file, stderr=subprocess.STDOUT, start_new_session=True
        )

    def stop(self, sig=signal.SIGTERM, timeout: float = 6.0) -> None:
        if self.process is None:
            return
        try:
            os.killpg(self.process.pid, sig)
        except (ProcessLookupError, PermissionError):
            pass
        try:
            self.process.wait(timeout)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(self.process.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
            self.process.wait(5)
        if self.log_file:
            self.log_file.close()
        self.process = None

    def log(self) -> str:
        try:
            return self.log_path.read_text(errors="replace")
        except OSError:
            return ""

    def mark(self) -> int:
        """Position in the log file: only the lines written after this point belong to the
        next step (the file survives an agent restart, so older lines prove nothing)."""
        try:
            return self.log_path.stat().st_size
        except OSError:
            return 0

    def since(self, mark: int) -> str:
        try:
            with self.log_path.open("rb") as handle:
                handle.seek(mark)
                return handle.read().decode(errors="replace")
        except OSError:
            return ""


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class Api:
    def __init__(self, base_url: str) -> None:
        self.base = base_url.rstrip("/")
        self.token: str | None = None

    def call(self, method: str, path: str, body=None, auth: bool = True, timeout: float = 15.0):
        data = None
        headers = {}
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        if auth and self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read()
                if "json" in response.headers.get("content-type", ""):
                    return response.status, json.loads(raw or b"{}"), dict(response.headers)
                return response.status, raw, dict(response.headers)
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            try:
                payload = json.loads(raw or b"{}")
            except ValueError:
                payload = raw.decode(errors="replace")
            return exc.code, payload, dict(exc.headers)

    def login(self, username: str, password: str) -> int:
        status, payload, _ = self.call("POST", "/api/auth/login", {"username": username, "password": password}, auth=False)
        if status == 200:
            self.token = payload["access_token"]
        return status


class E2E:
    def __init__(self) -> None:
        self.work = Path(tempfile.mkdtemp(prefix="e2e-", dir=SCRATCH_PARENT))
        self.port = free_port()
        self.api = Api(f"http://127.0.0.1:{self.port}")
        self.server: subprocess.Popen | None = None
        self.server_log = self.work / "server.log"
        self.agents: dict[str, AgentHandle] = {}
        self.checks: list[tuple[bool, str]] = []
        self.ledger: list[int] = []  # amount of every transaction this test creates
        self.xvfb: subprocess.Popen | None = None
        self.display: str | None = None

    def ensure_xvfb(self) -> str:
        """A private X server for the screenshot test (xvfb-run needs xauth, which is not installed)."""
        if self.xvfb is not None and self.xvfb.poll() is None:
            return self.display
        first = 90 + self.port % 1000
        for number in range(first, first + 5):
            display = f":{number}"
            log = open(self.work / "xvfb.log", "ab")
            process = subprocess.Popen(
                ["Xvfb", display, "-screen", "0", "1280x720x24", "-nolisten", "tcp"],
                stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
            )
            log.close()
            time.sleep(1.0)
            if process.poll() is None:
                self.xvfb, self.display = process, display
                return display
            process.wait(5)
        raise RuntimeError("could not start Xvfb on any display")

    # --- helpers ----------------------------------------------------------------
    def check(self, ok: bool, label: str, detail="") -> bool:
        self.checks.append((bool(ok), label))
        print(f"  [{'PASS' if ok else 'FAIL'}] {label}" + (f"   -- {str(detail)[:300]}" if detail and not ok else ""), flush=True)
        return bool(ok)

    def wait_for(self, predicate, timeout: float, interval: float = 0.4, label: str = "condition"):
        """Poll until predicate() is truthy; returns its value or None."""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                value = predicate()
            except Exception:  # e.g. the server is still starting
                value = None
            if value:
                return value
            time.sleep(interval)
        print(f"  (timed out after {timeout:.0f} s waiting for: {label})", flush=True)
        return None

    def pcs(self) -> dict[str, dict]:
        status, payload, _ = self.api.call("GET", "/api/pcs")
        assert status == 200, (status, payload)
        return {pc["name"]: pc for pc in payload["pcs"]}

    def pc(self, name: str) -> dict | None:
        return self.pcs().get(name)

    def port_closed(self) -> bool:
        """True when nothing accepts connections on the server port."""
        try:
            with socket.create_connection(("127.0.0.1", self.port), timeout=1.0):
                return False
        except OSError:
            return True

    def wait_pc(self, name: str, predicate, timeout: float = 15.0, label: str = "PC state"):
        def poll():
            pc = self.pc(name)
            return pc if pc and predicate(pc) else None

        return self.wait_for(poll, timeout, label=label)

    def events(self, pc_id: int) -> list[dict]:
        return self.api.call("GET", f"/api/pcs/{pc_id}/events?limit=200")[1]["events"]

    def server_env(self) -> dict[str, str]:
        env = dict(os.environ)
        env.update(
            {
                "WARNET_DATA_DIR": str(self.work / "server-data"),
                "WARNET_HOST": "127.0.0.1",
                "WARNET_PORT": str(self.port),
                "WARNET_ADMIN_USERNAME": ADMIN_USER,
                "WARNET_ADMIN_PASSWORD": ADMIN_PASSWORD,
                "WARNET_AGENT_ENROLL_SECRET": SECRET,
                "WARNET_HEARTBEAT_INTERVAL_SECONDS": "1",
                "WARNET_OFFLINE_AFTER_SECONDS": "4",
                "WARNET_OFFLINE_GRACE_SECONDS": "2",
                "WARNET_STALE_LINK_SECONDS": "10",
                "WARNET_CAFE_NAME": "E2E Warnet",
                "WARNET_TIMEZONE": "Asia/Jakarta",
                "WARNET_LOG_LEVEL": "INFO",
            }
        )
        return env

    def start_server(self) -> None:
        log = open(self.server_log, "ab")
        self.server = subprocess.Popen(
            [PYTHON, "run.py"], cwd=SERVER, env=self.server_env(), stdout=log, stderr=subprocess.STDOUT, start_new_session=True
        )
        log.close()

    def stop_server(self) -> None:
        if self.server is None:
            return
        self.server.send_signal(signal.SIGTERM)
        try:
            self.server.wait(10)
        except subprocess.TimeoutExpired:
            self.server.kill()
            self.server.wait(5)
        self.server = None

    def add_agent(self, name: str, *, xvfb: bool = False, secret: str | None = SECRET) -> AgentHandle:
        data_dir = self.work / f"agent-{name}"  # same folder on purpose: token and saved session survive a restart
        command = [
            PYTHON, "run_agent.py", "--headless", "--server", f"http://127.0.0.1:{self.port}", "--pc-name", name,
            "--data-dir", str(data_dir), "--heartbeat", "1", "--log-level", "DEBUG",
        ]
        if secret is not None:
            command += ["--secret", secret]
        env = dict(os.environ)
        if xvfb:
            env["DISPLAY"] = self.ensure_xvfb()
        handle = AgentHandle(name, command, self.work / f"agent-{name}.log", env)
        handle.start()
        self.agents[name] = handle
        return handle

    def stop_agent(self, name: str) -> None:
        handle = self.agents.pop(name, None)
        if handle:
            handle.stop()

    def stop_all(self) -> None:
        for name in list(self.agents):
            self.stop_agent(name)
        self.stop_server()
        if self.xvfb is not None:
            try:
                os.killpg(self.xvfb.pid, signal.SIGTERM)
                self.xvfb.wait(5)
            except (ProcessLookupError, PermissionError, subprocess.TimeoutExpired):
                try:
                    os.killpg(self.xvfb.pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass
            self.xvfb = None

    def tails(self, lines: int = 25) -> str:
        out = []
        for path in [self.server_log] + sorted(self.work.glob("agent-*.log")):
            content = path.read_text(errors="replace").splitlines()
            out.append(f"--- {path.name} (last {lines} lines) ---")
            out += content[-lines:]
        return "\n".join(out)

    def start_session(self, name: str, tier_id: int, minutes: int, expect_amount: int | None = None) -> dict:
        """Start a session on `name`; registers the charge in the expected ledger."""
        status, payload, _ = self.api.call("POST", f"/api/pcs/{self.pc(name)['id']}/sessions", {"tier_id": tier_id, "minutes": minutes})
        assert status == 201, (status, payload)
        assert payload["transaction"]["amount_paid"] == payload["session"]["total_paid"]
        if expect_amount is not None:
            assert payload["transaction"]["amount_paid"] == expect_amount, payload["transaction"]
        self.ledger.append(payload["transaction"]["amount_paid"])
        self.wait_pc(name, lambda pc: pc["agent_locked"] is False and pc["status"] == "in_use", 15, f"{name} unlocked")
        return payload

    # --- the scenarios ----------------------------------------------------------
    def run(self) -> bool:
        print(f"e2e: scratch folder {self.work}, server port {self.port}", flush=True)
        self.start_server()
        healthy = self.wait_for(
            lambda: self.api.call("GET", "/api/health", auth=False)[1].get("status") == "ok", 25, label="server health"
        )
        if not self.check(healthy, "server starts and /api/health answers"):
            return False

        print("\n[1] sign-in, pricing", flush=True)
        self.check(self.api.login(ADMIN_USER, ADMIN_PASSWORD) == 200, "admin can sign in")
        self.check(self.api.login(ADMIN_USER, "wrong-password") == 401, "wrong password is refused")
        status, tiers, _ = self.api.call("GET", "/api/pricing")
        self.check(status == 200 and {t["tier_name"] for t in tiers["tiers"]} == {"VIP", "Standard"}, "default tiers VIP + Standard exist", tiers)
        vip = next(t for t in tiers["tiers"] if t["tier_name"] == "VIP")
        standard = next(t for t in tiers["tiers"] if t["tier_name"] == "Standard")
        self.check(vip["price_per_hour"] == 10000 and standard["price_per_hour"] == 5000, "VIP 10k / Standard 5k per hour")
        one_minute = self.api.call("GET", f"/api/pricing/quote?minutes=1&tier_id={standard['id']}")[1]["amount"]
        print(f"     server quote for 1 min Standard: Rp {one_minute}", flush=True)

        print("\n[2] agents enrol over the WebSocket and come online", flush=True)
        self.add_agent("PC-01")
        self.add_agent("PC-02")
        self.add_agent("PC-03", xvfb=True)

        def all_online():
            pcs = [self.pc(n) for n in ("PC-01", "PC-02", "PC-03")]
            return all(pc and pc["online"] and pc["agent_locked"] is True and pc["status"] == "available" for pc in pcs)

        self.check(self.wait_for(all_online, 30, label="3 PCs online") is not None, "3 agents enrolled: online, locked, status available")
        if not all(self.pc(n) for n in ("PC-01", "PC-02", "PC-03")):
            return False  # nothing else can be tested without the agents
        log1 = self.agents["PC-01"].log()
        self.check("enrolled by the server" in log1, "agent was enrolled (token issued by the server)")
        self.check((self.work / "agent-PC-01" / "token").is_file(), "agent saved its token")
        pc1 = self.pc("PC-01")
        types = [e["type"] for e in self.events(pc1["id"])]
        self.check("agent_connected" in types, "PC events show agent_connected", types)

        print("\n[3] remote screen (Xvfb display) and the no-display failure path", flush=True)
        pc3 = self.pc("PC-03")
        shot = self.wait_for(lambda: (lambda r: r if r[0] == 200 else None)(self.api.call("GET", f"/api/pcs/{pc3['id']}/screen")), 15, label="screenshot")
        if self.check(shot is not None, "GET /pcs/PC-03/screen returns a JPEG", self.api.call("GET", f"/api/pcs/{pc3['id']}/screen")[1]):
            from PIL import Image

            image = Image.open(io.BytesIO(shot[1]))
            self.check(image.format == "JPEG" and 320 <= image.width <= 1024, f"JPEG is valid, {image.width}x{image.height} px, {len(shot[1]) // 1024} KB")
            self.check(shot[2].get("content-type", "").startswith("image/jpeg"), "content-type image/jpeg")
            self.check("no screenshot" not in self.agents["PC-03"].log(), "agent produced the frame only on request")
        status, payload, _ = self.api.call("GET", f"/api/pcs/{pc1['id']}/screen")
        self.check(status == 502, "screenshot on a PC without a display fails cleanly with 502", payload)
        self.check("screenshot request failed" in self.agents["PC-01"].log(), "agent reported the capture failure in its log")

        print("\n[4] start a session, add time, ping", flush=True)
        started = self.start_session("PC-01", vip["id"], 60, expect_amount=10000)
        self.check(3590 <= self.pc("PC-01")["remaining_seconds"] <= 3600, "remaining time 60 min on the dashboard")
        self.check("PC unlocked" in self.agents["PC-01"].log(), "agent log shows the unlock")
        sid = started["session"]["id"]
        status, extended, _ = self.api.call("POST", f"/api/sessions/{sid}/extend", {"minutes": 30})
        self.check(status == 201 and extended["session"]["total_minutes"] == 90, "add 30 min -> 90 min", extended)
        self.check(extended["transaction"]["amount_paid"] == 5000 and extended["transaction"]["kind"] == "add_time", "30 more min VIP charged Rp 5.000 as add_time")
        self.ledger.append(5000)
        extended_pc = self.wait_pc("PC-01", lambda pc: pc["remaining_seconds"] >= 5390 and pc["agent_locked"] is False, 15, "90 min left")
        self.check(extended_pc is not None, "agent applied the extension (remaining 90 min, still unlocked)")
        self.check("minute(s) added" in self.agents["PC-01"].log(), "customer saw the 'time added' toast")
        status, pong, _ = self.api.call("POST", f"/api/pcs/{pc1['id']}/ping")
        self.check(status == 200 and pong["ok"] and pong["agent_state"]["session_id"] == sid, "ping returns the agent's state", pong)

        print("\n[5] force lock from the dashboard", flush=True)
        status, locked, _ = self.api.call("POST", f"/api/pcs/{pc1['id']}/lock")
        locked_pc = self.wait_pc("PC-01", lambda pc: pc["agent_locked"] is True and pc["session"] is None, 15, "PC-01 locked")
        self.check(locked_pc is not None, "POST /pcs/PC-01/lock: agent locked, session closed", locked)
        self.check(locked.get("session_ended") is True and locked.get("pc", {}).get("agent_locked") is True,
                   "response already shows the locked PC and the ended session (no wait for a heartbeat)", str(locked)[:300])
        self.check("PC locked (admin)" in self.agents["PC-01"].log(), "agent log shows the admin lock")

        print("\n[6] the countdown ends by itself (1-minute session, waits about a minute)", flush=True)
        agent2 = self.agents["PC-02"]
        mark6 = agent2.mark()
        short = self.start_session("PC-02", standard["id"], 1, expect_amount=one_minute)
        short_id = short["session"]["id"]
        started_at = time.monotonic()

        def expired_on_server():
            pc = self.pc("PC-02")
            if pc["agent_locked"] is True and pc["session"] is None and pc["status"] == "available":
                return pc
            return None

        self.wait_for(expired_on_server, 95, interval=1.0, label="PC-02 expires")
        elapsed = time.monotonic() - started_at
        agent_log = agent2.since(mark6)
        self.check(self.pc("PC-02")["session"] is None and self.pc("PC-02")["agent_locked"] is True,
                   "PC-02 was locked when the time ran out", f"elapsed {elapsed:.0f} s")
        self.check(50 <= elapsed <= 80, "expiry happened right after the paid minute")
        self.check("PC locked (expired)" in agent_log, "lock screen shows 'TIME IS UP' (whoever noticed the expiry first)")
        self.check("Last minute" not in agent_log and "5 minutes remaining" not in agent_log,
                   "no warning toast for a session bought with a single minute (both thresholds start crossed)")
        status, txs, _ = self.api.call("GET", f"/api/transactions?pc_id={short['session']['pc_id']}")
        row = next((t for t in txs["items"] if t["session_id"] == short_id), None)
        self.check(row is not None and row["amount_paid"] == one_minute, "expired session is in the ledger")
        events = [e for e in self.events(short["session"]["pc_id"]) if "expir" in e["type"]]
        self.check(bool(events), "server recorded the expiry in the PC events", events)

        print("\n[7] lost connection: PC shows Offline, paid time keeps running, reconnect resumes the session", flush=True)
        pc3 = self.pc("PC-03")
        s3 = self.start_session("PC-03", vip["id"], 60, expect_amount=10000)
        self.stop_agent("PC-03")
        offline = self.wait_pc("PC-03", lambda pc: pc["online"] is False and pc["status"] == "offline", 30, "PC-03 offline")
        self.check(offline is not None, "after the agent stops the PC shows Offline")
        self.check(offline["session"] is not None and offline["remaining_seconds"] > 3000, "the paid session itself keeps running on the server")
        handle = self.add_agent("PC-03", xvfb=True)

        def resumed():
            pc = self.pc("PC-03")
            return pc if pc["online"] and pc["agent_locked"] is False and pc["session"] and pc["session"]["id"] == s3["session"]["id"] else None

        self.check(self.wait_for(resumed, 30, label="PC-03 back") is not None, "restarted agent reconnected with its token and resumed the same session")
        self.check("from the saved state" in handle.log(), "agent restored the session from disk before the server answered")
        pcs_now = self.pcs()
        self.check(len(pcs_now) == 3 and pcs_now["PC-03"]["first_seen_at"] == pc3["first_seen_at"], "reconnect did not create a duplicate PC")

        print("\n[8] end the session while the PC is offline -> agent locks on reconnect", flush=True)
        self.stop_agent("PC-03")
        status, _, _ = self.api.call("POST", f"/api/sessions/{s3['session']['id']}/end")
        self.check(status == 200, "session on the offline PC was ended on the server")
        handle = self.add_agent("PC-03", xvfb=True)
        resynced = self.wait_pc("PC-03", lambda pc: pc["online"] and pc["agent_locked"] is True and pc["session"] is None, 30, "PC-03 resync")
        self.check(resynced is not None, "agent came back, applied sync (no session) and locked")
        self.check("PC locked (no_session)" in handle.log(), "agent log: PC locked (no_session)")

        print("\n[9] server outage: the countdown goes on, an agent expires a session alone, all reconnect", flush=True)
        agent1, agent2 = self.agents["PC-01"], self.agents["PC-02"]
        mark1, mark2 = agent1.mark(), agent2.mark()
        s1 = self.start_session("PC-01", standard["id"], 60, expect_amount=5000)
        short2 = self.start_session("PC-02", standard["id"], 1, expect_amount=one_minute)
        short2_id = short2["session"]["id"]
        pc2_id = short2["session"]["pc_id"]
        known_events = {e["id"] for e in self.events(pc2_id)}
        stopped_at = time.monotonic()
        self.stop_server()

        def notices_loss() -> bool:
            log = agent1.since(mark1)
            return "cannot reach the server" in log or "connection closed" in log

        # the agent logs the failure 2-3 s after the connection drops (seen at 2.3 s), so wait for it
        self.check(self.wait_for(notices_loss, 12, interval=0.25, label="agent notices the outage") is not None,
                   "agent noticed the lost server and keeps retrying")

        def self_expired():
            new = agent2.since(mark2)
            return f"time is up for session {short2_id}" in new and "PC locked (expired)" in new

        self.check(self.wait_for(self_expired, 90, interval=1.0, label="agent-driven expiry") is not None,
                   "with no server to ask, the agent locked the PC itself when its own timer hit zero")
        self.check(time.monotonic() - stopped_at >= 50, "... which took the whole paid minute (the server was really down)")
        self.check("the session_expired event is queued until the link is back" in agent2.since(mark2),
                   "the session_expired event is queued until the server is back")
        self.check("PC locked" not in agent1.since(mark1), "PC-01 was not locked because of the outage")
        self.check(self.port_closed(), "no server was listening during that time")
        self.start_server()
        healthy = self.wait_for(lambda: self.api.call("GET", "/api/health", auth=False)[0] == 200, 30, label="server back")
        self.check(healthy, "server restarted on the same database")
        self.check(self.api.login(ADMIN_USER, ADMIN_PASSWORD) == 200, "admin signs in after the restart (signing key persisted)")

        def same_session():
            pc = self.pc("PC-01")
            return pc if pc["online"] and pc["agent_locked"] is False and pc["session"] and pc["session"]["id"] == s1["session"]["id"] else None

        self.check(self.wait_for(same_session, 60, label="PC-01 reconnect") is not None, "PC-01 reconnected and the same session continued")
        self.check(self.pc("PC-01")["remaining_seconds"] > 3300, "the countdown ran on through the outage (about 55+ min left)")

        def pc02_back():
            pc = self.pc("PC-02")
            return pc if pc["online"] and pc["agent_locked"] is True and pc["session"] is None else None

        self.check(self.wait_for(pc02_back, 60, label="PC-02 reconnect") is not None, "PC-02 reconnected locked (session over)")
        acknowledged = self.wait_for(
            lambda: "the session_expired event reached the server" in agent2.since(mark2), 30, label="event acknowledged"
        )
        self.check(acknowledged is not None, "the queued session_expired event was delivered and acknowledged after the restart")
        rows = [e for e in self.events(pc2_id) if e["type"] == "agent_session_expired" and e["id"] not in known_events]
        self.check(bool(rows) and any(f'"session_id": {short2_id}' in (e["detail"] or "") for e in rows),
                   "the server recorded the agent's expiry event for that session", rows)
        self.check(len(rows) == 1, "the event was handled exactly once", rows)

        print("\n[10] admin WebSocket pushes the live grid", flush=True)
        try:
            import websockets

            async def watch() -> dict:
                async with websockets.connect(f"ws://127.0.0.1:{self.port}/api/ws/admin?token={self.api.token}", open_timeout=10) as ws:
                    hello = json.loads(await asyncio.wait_for(ws.recv(), 10))
                    snapshot = json.loads(await asyncio.wait_for(ws.recv(), 10))
                    await ws.send(json.dumps({"type": "ping"}))
                    pong = json.loads(await asyncio.wait_for(ws.recv(), 10))
                    return {
                        "hello": hello.get("type"),
                        "pcs": len(snapshot.get("pcs", [])),
                        "cafe": hello.get("meta", {}).get("cafe_name"),
                        "pong": pong.get("type"),
                    }

            seen = asyncio.run(watch())
            self.check(seen == {"hello": "hello", "pcs": 3, "cafe": "E2E Warnet", "pong": "pong"}, "WS /api/ws/admin: hello + 3 PCs + ping/pong", seen)

            async def bad_token() -> int:
                async with websockets.connect(f"ws://127.0.0.1:{self.port}/api/ws/admin?token=nope", open_timeout=10) as ws:
                    try:
                        await ws.recv()
                    except Exception:
                        pass
                    code = ws.close_code
                    try:
                        await asyncio.wait_for(ws.wait_closed(), 5)
                    except Exception:
                        pass
                    return ws.close_code or code or -1

            self.check(asyncio.run(bad_token()) == 4401, "admin WS with a bad token is closed with 4401")
        except ImportError:
            self.check(False, "websockets module missing for the admin WS check")

        print("\n[11] agent with a wrong secret is refused, no PC created", flush=True)
        bad = self.add_agent("PC-BAD", secret="not-the-secret")
        refused = self.wait_for(lambda: "not authorized by the server" in bad.log(), 20, label="refused agent")
        self.check(refused is not None, "server refused the agent; the agent reports it on the lock screen and in its log")
        self.check("PC-BAD" not in self.pcs(), "refused agent did not appear as a PC")
        time.sleep(6)
        self.check(bad.log().count("connected to") == 1, "a refused agent waits a minute before trying again (no retry storm)",
                  [line for line in bad.log().splitlines() if "connected to" in line or "not authorized" in line])
        bad.stop()
        self.agents.pop("PC-BAD", None)

        print("\n[12] remote shutdown (this Linux agent cannot: the refusal must change nothing)", flush=True)
        pc1 = self.pc("PC-01")
        status, shut, _ = self.api.call("POST", f"/api/pcs/{pc1['id']}/shutdown", {"message": "closing time"})
        print(f"     shutdown response: {status} {str(shut)[:200]}", flush=True)
        self.check(status == 502 and isinstance(shut, dict) and shut.get("code") == "agent_error", "unsupported shutdown is refused with a clear 502 agent_error", shut)
        after = self.pc("PC-01")
        self.check(after["agent_locked"] is False and after["session"] and after["session"]["id"] == s1["session"]["id"],
                   "nothing changed: the session is still running and the PC is still unlocked")
        self.check("shutdown request refused" in self.agents["PC-01"].log(), "agent log shows the refusal")

        print("\n[13] ledger, CSV export, receipt, daily report", flush=True)
        status, txs, _ = self.api.call("GET", "/api/transactions?limit=50")
        expected_total = sum(self.ledger)
        self.check(status == 200 and txs["total"] == len(self.ledger), f"ledger has {len(self.ledger)} rows (got {txs.get('total')}): {self.ledger}")
        self.check(sum(t["amount_paid"] for t in txs["items"]) == expected_total, f"sum of the ledger is Rp {expected_total}")
        status, csv_bytes, _ = self.api.call("GET", "/api/transactions/export.csv")
        lines = csv_bytes.decode("utf-8-sig").splitlines()
        self.check(status == 200 and len(lines) == len(self.ledger) + 1 and lines[0].startswith("id,sold_at"), "CSV export: header + one row per transaction")
        first = txs["items"][0]
        status, receipt, _ = self.api.call("GET", f"/api/transactions/{first['id']}/receipt?token={self.api.token}", auth=False)
        text = receipt.decode(errors="replace") if isinstance(receipt, bytes) else str(receipt)
        self.check(status == 200 and all(word in text for word in ("E2E Warnet", first["pc_name"], "Rp ")),
                   "receipt page shows cafe, PC and price", first.get("pc_name"))
        self.check(all(word in text for word in ("Date", "Time", "Duration")), "receipt has Date, Time and Duration")
        status, daily, _ = self.api.call("GET", "/api/reports/daily")
        self.check(status == 200 and daily["total_amount"] == expected_total and daily["transaction_count"] == len(self.ledger), "daily report equals the ledger", daily)
        status, series, _ = self.api.call("GET", "/api/reports/series?days=7")
        self.check(status == 200 and len(series["days"]) == 7 and series["total"] == expected_total, "7-day series equals the ledger")

        print("\n[14] agent restart without a session keeps the PC locked (fail closed)", flush=True)
        self.stop_agent("PC-02")
        handle = self.add_agent("PC-02")
        still_locked = self.wait_pc("PC-02", lambda pc: pc["online"] and pc["agent_locked"] is True and pc["session"] is None, 30, "PC-02 back")
        self.check(still_locked is not None, "restarted agent comes back locked with no session")
        self.check("PC locked (startup)" in handle.log(), "agent started fail-closed (startup lock) before the server answered")

        return all(ok for ok, _ in self.checks)


def main() -> int:
    SCRATCH_PARENT.mkdir(parents=True, exist_ok=True)
    e2e = E2E()
    try:
        ok = e2e.run()
    except Exception:
        traceback.print_exc()
        ok = False
    finally:
        e2e.stop_all()
    failed = sum(1 for passed, _ in e2e.checks if not passed)
    print(f"\n{len(e2e.checks) - failed}/{len(e2e.checks)} checks passed", flush=True)
    if ok:
        shutil.rmtree(e2e.work, ignore_errors=True)
        print(f"scratch removed ({e2e.work.name})")
    else:
        print(f"FAILED - logs kept in {e2e.work}")
        print(e2e.tails())
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
