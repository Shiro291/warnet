"""What Chromium actually does when a dashboard page loaded over HTTPS talks to
an HTTP server - the measurement behind the README's "local and online" section.

Sets up: the real FastAPI server on 0.0.0.0 (HTTP only) and a page served over
HTTPS (self-signed certificate) that calls that server by four kinds of address.
For each target it records the fetch result, the WebSocket result and the
browser console text, i.e. the browser's own mixed-content behaviour:

  loopback address  http://127.0.0.1      and by name  http://localhost
  local network name  http://<name>.local  (mapped to this machine; Chrome treats
                    it like a private IP literal such as 192.168.1.10)
  this machine's own address when it is a public one (neither loopback nor local)

A headless browser cannot answer the "local network" permission prompt that
Chrome 142+ shows a real user, so only the scheme rule is measured here.

    python tests/mixed_content_check.py

Needs the Vercel build first (node tools/vercel-build.mjs -> dist/index.html) and openssl.
"""
import ipaddress
import json
import os
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

PROJECT = Path(__file__).resolve().parent.parent  # the warnet-management-system folder
SCRATCH = Path(os.environ.get("WARNET_TEST_TMP") or tempfile.gettempdir())
API_PORT, WEB_PORT = 18501, 18502


def free_port(port):
    with socket.socket() as s:
        try:
            s.bind(("0.0.0.0", port))
            return port
        except OSError:
            s.bind(("0.0.0.0", 0))
            return s.getsockname()[1]


API_PORT, WEB_PORT = free_port(API_PORT), free_port(WEB_PORT)


def own_address():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))  # no packet is sent; picks the default route
            return s.getsockname()[0]
        except OSError:
            return None


LOCAL_NAME = "warnet.lna-test.local"  # mapped to 127.0.0.1 by the browser launch argument


PROBE = """
async (base) => {
  const out = {};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try { const r = await fetch(base + "/api/health", { signal: controller.signal });
        out.fetch = "HTTP " + r.status; }
  catch (e) { out.fetch = "ERROR " + (e.message || e); }
  clearTimeout(timer);
  out.ws = await new Promise((resolve) => {
    let ws;
    try { ws = new WebSocket(base.replace(/^http/, "ws") + "/api/ws/admin?token=invalid"); }
    catch (e) { return resolve("ERROR " + (e.message || e)); }
    const started = Date.now();
    const t = setTimeout(() => { try { ws.close(); } catch (e) {} resolve("timeout"); }, 6000);
    const done = (what) => { clearTimeout(t); resolve(what + " after " + (Date.now() - started) + " ms"); };
    ws.onopen = () => done("OPEN");
    ws.onclose = (e) => done("CLOSED code " + e.code);
  });
  return out;
}
"""


def main() -> int:
    work = Path(tempfile.mkdtemp(prefix="mixed-", dir=SCRATCH))
    page_html = (PROJECT / "dist/index.html").read_bytes()
    console = []
    procs = []
    try:
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                        "-keyout", str(work / "key.pem"), "-out", str(work / "cert.pem")],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        class Page(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(page_html)))
                self.end_headers()
                self.wfile.write(page_html)

            def log_message(self, *args):
                pass

        web = ThreadingHTTPServer(("127.0.0.1", WEB_PORT), Page)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(str(work / "cert.pem"), str(work / "key.pem"))
        web.socket = ctx.wrap_socket(web.socket, server_side=True)
        threading.Thread(target=web.serve_forever, daemon=True).start()

        env = dict(os.environ)
        env.update({
            "WARNET_DATA_DIR": str(work / "server-data"), "WARNET_HOST": "0.0.0.0",
            "WARNET_PORT": str(API_PORT), "WARNET_AGENT_ENROLL_SECRET": "mixed-content-test",
            "WARNET_ADMIN_PASSWORD": "mixed-content-test", "WARNET_LOG_LEVEL": "ERROR",
        })
        log = open(work / "server.log", "ab")
        procs.append(subprocess.Popen([sys.executable, "run.py"], cwd=PROJECT / "server", env=env,
                                      stdout=log, stderr=subprocess.STDOUT, start_new_session=True))
        base = f"http://127.0.0.1:{API_PORT}"
        for _ in range(60):
            try:
                urllib.request.urlopen(base + "/api/health", timeout=1)
                break
            except Exception:
                time.sleep(0.4)
        else:
            print("[FAIL] the API server did not start")
            return 1

        own = own_address()
        targets = [("loopback address", "http://127.0.0.1"), ("localhost name", "http://localhost"),
                   ("local-network name", f"http://{LOCAL_NAME}")]
        if own:
            kind = "public" if ipaddress.ip_address(own).is_global else "private"
            targets.append((f"own address ({kind})", f"http://{own}"))
        results = {}
        with sync_playwright() as p:
            browser = p.chromium.launch(args=["--ignore-certificate-errors",
                                              f"--host-resolver-rules=MAP {LOCAL_NAME} 127.0.0.1"])
            context = browser.new_context(ignore_https_errors=True)
            page = context.new_page()
            page.on("console", lambda m: console.append(m.text))
            page.goto(f"https://127.0.0.1:{WEB_PORT}/")
            print(f"Chromium {browser.version}; page scheme https, server scheme http\n")
            for label, host in targets:
                console.clear()
                out = page.evaluate(PROBE, f"{host}:{API_PORT}")
                out["console"] = [c[:230] for c in console]
                results[label] = out
                print(f"--- {label}: {host}:{API_PORT}")
                print(f"    fetch      : {out['fetch']}")
                print(f"    WebSocket  : {out['ws']}")
                for c in out["console"][:3]:
                    print(f"    console    : {c}")
            browser.close()

        print("\nSummary")
        for label, r in results.items():
            print(f"  {label:24} fetch {'REACHED the server' if r['fetch'].startswith('HTTP') else 'BLOCKED / failed'}"
                  f"   websocket {r['ws']}")
        return 0
    finally:
        for proc in reversed(procs):
            try:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.wait(5)
            except Exception:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except Exception:
                    pass
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
