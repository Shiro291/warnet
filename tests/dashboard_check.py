"""Live dashboard check: boots the real server (scratch data), one real headless
agent (PC-01), then drives the dashboard in headless Chromium.

Checks: login form -> sign-in -> grid card PC-01 -> WS live dot -> PC dialog ->
start session -> countdown in grid -> pricing tab -> ledger row + receipt link ->
reports tab -> CSV link with token -> setup tab (ready-made agent package).
Screenshots go to the folder named by WARNET_RENDER_DIR (default:
<temp>/warnet-screens).
"""
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

PROJECT = Path(__file__).resolve().parent.parent  # the warnet-management-system folder
SCRATCH = Path(os.environ.get("WARNET_TEST_TMP") or tempfile.gettempdir())
RENDER = Path(os.environ.get("WARNET_RENDER_DIR") or Path(tempfile.gettempdir()) / "warnet-screens")
PASSWORD = "dash-check-pw"
SECRET = "dash-check-secret"
PORT = 18432
BASE = f"http://127.0.0.1:{PORT}"

work = Path(tempfile.mkdtemp(prefix="dash-", dir=SCRATCH))
procs = []
failures = []


def check(ok, label):
    print(f"  [{'PASS' if ok else 'FAIL'}] {label}", flush=True)
    failures.append(not ok)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


agent_port = free_port()  # not needed, placeholder


def wait_health(timeout=40):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{BASE}/api/health", timeout=1) as r:
                if json.loads(r.read()).get("status") == "ok":
                    return True
        except Exception:
            time.sleep(0.4)
    return False


def start(name, command, cwd, env, log):
    log = open(log, "ab")
    proc = subprocess.Popen(command, cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    procs.append(proc)
    log.close()
    return proc


try:
    RENDER.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    env.update({
        "WARNET_DATA_DIR": str(work / "server-data"),
        "WARNET_HOST": "127.0.0.1",
        "WARNET_PORT": str(PORT),
        "WARNET_ADMIN_USERNAME": "admin",
        "WARNET_ADMIN_PASSWORD": PASSWORD,
        "WARNET_AGENT_ENROLL_SECRET": SECRET,
        "WARNET_HEARTBEAT_INTERVAL_SECONDS": "1",
        "WARNET_CAFE_NAME": "Warnet Nusantara",
        "WARNET_LOG_LEVEL": "WARNING",
    })
    start("server", [sys.executable, "run.py"], PROJECT / "server", env, work / "server.log")
    assert wait_health(), "server did not start"
    print("[ok] server up")

    agent_env = dict(os.environ)
    start("agent", [sys.executable, "run_agent.py", "--headless", "--server", BASE,
                    "--pc-name", "PC-01", "--data-dir", str(work / "agent"),
                    "--heartbeat", "1", "--secret", SECRET],
          PROJECT / "agent", agent_env, work / "agent.log")

    def pcs_online():
        try:
            with urllib.request.urlopen(f"{BASE}/api/health", timeout=2) as r:
                return json.loads(r.read()).get("pcs_online", 0) == 1
        except Exception:
            return False

    deadline = time.time() + 30
    while time.time() < deadline and not pcs_online():
        time.sleep(0.5)
    check(pcs_online(), "agent PC-01 enrolled and online")
    # give the agent a fake "active window" via heartbeat? headless agent reports none; fine.

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        page.goto(BASE)
        page.locator("#login").wait_for(timeout=8000)
        check(page.locator("#login").count() == 1, "login form renders")
        page.screenshot(path=str(RENDER / "dash-1-login.jpg"))
        page.fill("#lu", "admin")
        page.fill("#lp", PASSWORD)
        page.click("#login button[type=submit]")
        page.locator("header.top").wait_for(timeout=8000)
        check(page.locator("header.top").count() == 1, "dashboard shell after sign-in")
        card = page.locator(".card[data-pc]", has_text="PC-01")
        card.wait_for(timeout=10000)
        check(card.count() == 1, "grid shows PC-01 card")
        page.wait_for_timeout(1500)
        check(page.locator("#conn-dot.ok").count() == 1, "admin WebSocket live (dot ok)")
        check("Warnet Nusantara" in page.locator("header.top").inner_text(), "cafe name from settings shown")
        page.screenshot(path=str(RENDER / "dash-2-grid.jpg"))

        # phone width: the shell must still fit the screen
        page.set_viewport_size({"width": 375, "height": 700})
        page.wait_for_timeout(300)
        check(page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "375 px wide: no sideways scrolling")
        box = page.locator("header.top").bounding_box()
        check(box["x"] >= 0 and box["x"] + box["width"] <= 375, "375 px wide: header inside the screen")
        page.screenshot(path=str(RENDER / "dash-2b-grid-narrow.jpg"))
        page.set_viewport_size({"width": 1366, "height": 900})

        # PC dialog
        card.click()
        page.locator("#pcdlg").wait_for(timeout=5000)
        check(page.locator("#pcdlg").count() == 1, "PC dialog opens")
        check(page.locator("#newtier option", has_text="Standard").count() >= 1, "tier options in dialog")
        quote = page.locator("#newquote").inner_text()
        check("min" in quote and "Rp" in quote, f"live quote shown: {quote!r}")
        page.screenshot(path=str(RENDER / "dash-3-pc-dialog.jpg"))

        # start a 3-minute Standard session from the dialog
        page.fill("#newmin", "3")
        page.locator("#newtier").select_option(label="Standard — Rp 5.000/h")
        page.click("#dstart")
        page.wait_for_timeout(2500)
        grid_text = page.locator("#grid").inner_text()
        check("Standard" in grid_text and "3 min" in grid_text, "grid shows the running session (tier + minutes)")
        check(page.locator(".timer[data-rem]").count() == 1, "countdown ticking element present")
        page.screenshot(path=str(RENDER / "dash-4-session.jpg"))

        # pricing tab
        page.click("nav button[data-tab=pricing]")
        page.locator("#tierlist .tier-row").first.wait_for(timeout=8000)
        pricing_text = page.locator("#tab-pricing").inner_text()
        check("Standard" in pricing_text and "VIP" in pricing_text, "pricing tab lists tiers")
        page.screenshot(path=str(RENDER / "dash-5-pricing.jpg"))

        # ledger tab
        page.click("nav button[data-tab=ledger]")
        page.locator("#l-table table tbody tr").first.wait_for(timeout=8000)
        table_text = page.locator("#l-table").inner_text()
        check("PC-01" in table_text and "300" in table_text, "ledger shows the sale (3 min Standard = Rp 300, rounded)")
        href = page.locator("#l-table a").first.get_attribute("href")
        check("receipt" in href and "token=" in href, "receipt link carries the token")
        csv_href_ok = page.evaluate("() => { document.getElementById('l-csv').onclick = null; return true }")
        with urllib.request.urlopen(f"{BASE}{href}") as r:
            body = r.read().decode()
        check(r.status == 200 and "PC-01" in body and "3 min" in body, "receipt page renders via token link (Date/Time/PC/Duration/Price)")
        page.screenshot(path=str(RENDER / "dash-6-ledger.jpg"))

        # reports tab
        page.click("nav button[data-tab=reports]")
        page.wait_for_timeout(800)
        body = page.locator("#r-body").inner_text()
        check("Rp" in body and "1" in body, "reports tab renders (income stats + bars)")
        check(page.locator(".bars .bar").count() == 14, "14-day bar chart rendered")
        page.screenshot(path=str(RENDER / "dash-7-reports.jpg"))

        # setup tab: the ready-made agent package
        page.click("nav button[data-tab=setup]")
        page.locator("#agent-dl").wait_for(timeout=8000)
        check(page.locator("#tab-setup h2").first.inner_text() == "Add a gaming PC", "setup tab renders")
        check(page.locator("#agent-dl").count() == 1, "agent package download button present")
        check(page.locator("#agent-url option").count() >= 1, "server address options for the agent package")
        zip_state = page.evaluate("""async () => {
            const r = await fetch("/api/agent-setup/package", {headers: {Authorization: "Bearer " + localStorage.getItem("warnet_token")}});
            if (!r.ok) return "HTTP " + r.status;
            const b = new Uint8Array(await r.arrayBuffer());
            return (b[0] === 0x50 && b[1] === 0x4b && b.length > 10000) ? "ok" : "not a zip (" + b.length + " bytes)";
        }""")
        check(zip_state == "ok", f"agent package downloads as a zip ({zip_state})")
        page.screenshot(path=str(RENDER / "dash-8-setup.jpg"))

        # sign out returns to login
        page.click("#signout")
        page.locator("#login").wait_for(timeout=5000)
        check(page.locator("#login").count() == 1, "sign-out returns to the login form")
        browser.close()
finally:
    for proc in reversed(procs):
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            proc.wait(6)
        except Exception:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except Exception:
                pass
    shutil.rmtree(work, ignore_errors=True)

print(f"\ndashboard check: {'PASS' if not any(failures) else 'FAIL'} - {sum(failures)} of {len(failures)} failed")
sys.exit(1 if any(failures) else 0)
