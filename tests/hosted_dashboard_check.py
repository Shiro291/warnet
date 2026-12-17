"""Dashboard check for the local and the hosted (Vercel-style) deployment.

Boots the real FastAPI server and serves the Vercel build (dist/index.html) from
a separate origin, over HTTP and over HTTPS (self-signed certificate, as a
stand-in for https://<project>.vercel.app), then drives headless Chromium:

  A  local mode    - the dashboard served by the FastAPI server itself
  B  hosted (http) - static origin, server address from ?server=
  C  hosted (https)- loopback http server by address  (127.0.0.1)
  D  hosted (https)- loopback http server by name      (localhost)
  J  hosted (https)- server behind https: sign-in and live link over wss://
  E  hosted (https)- http server on an address that is neither loopback nor local:
                     blocked as mixed content, sign-in explains it, no dashboard
  E2 hosted (https)- http server on the local network (a .local name mapped to this
                     machine, the class Chrome also uses for 192.168.x.x literals):
                     requests pass, the live WebSocket is refused -> polling mode
  F  hosted (https)- unreachable https server: error shown, page keeps working
  G  ?server= is removed from the address bar after it was read
  H  WARNET_API_BASE baked in at build time prefills the server field
  I  hosted (https)- loopback address with nothing listening: said plainly
  K  375 px wide  - the sign-in form and the longest error stay inside the screen

    python tests/hosted_dashboard_check.py

Needs the Vercel build first (node tools/vercel-build.mjs -> dist/index.html) and openssl.
Headless Chromium cannot answer the "local network" permission prompt that
Chrome 142+ shows a real user; see the README for what that means.
"""
from __future__ import annotations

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

ROOT = Path(__file__).resolve().parent.parent  # the warnet-management-system folder
SCRATCH = Path(os.environ.get("WARNET_TEST_TMP") or tempfile.gettempdir())
PY = sys.executable
PASSWORD = "hosted-check-pw"
results: list[tuple[bool, str]] = []


def check(ok: bool, label: str) -> None:
    print(f"  [{'PASS' if ok else 'FAIL'}] {label}", flush=True)
    results.append((bool(ok), label))


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def own_address() -> str:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))  # no packet is sent; picks the default route
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def non_local_address() -> str:
    """An http address that is neither loopback nor on the local network: this machine's
    own address when it is a public one (an unblocked request would really succeed),
    otherwise a TEST-NET-1 address (RFC 5737, never routed)."""
    import ipaddress
    own = own_address()
    try:
        if ipaddress.ip_address(own).is_global:
            return own
    except ValueError:
        pass
    return "192.0.2.10"


LOCAL_NAME = "warnet.lna-test.local"  # mapped to 127.0.0.1 by the browser launch argument below


class Page(BaseHTTPRequestHandler):
    body = b""

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(self.body)))
        self.end_headers()
        self.wfile.write(self.body)

    def log_message(self, *args):
        pass


def serve_static(port: int, key: Path | None) -> ThreadingHTTPServer:
    Page.body = (ROOT / "dist/index.html").read_bytes()
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Page)
    if key:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(str(key.with_suffix(".crt")), str(key))
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def wait_url(url: str, timeout: float = 30.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1) as r:
                if r.status == 200:
                    return True
        except Exception:
            time.sleep(0.3)
    return False


def sign_in(page, user: str = "admin", password: str = PASSWORD) -> None:
    page.fill("#lu", user)
    page.fill("#lp", password)
    page.click("#login button[type=submit]")


def live(page) -> bool:
    page.wait_for_selector("#grid", timeout=15000)
    page.wait_for_function("document.querySelector('#conn-txt').textContent === 'live'", timeout=15000)
    return True


def reset(page):
    page.evaluate("localStorage.clear()")


def start_tls_proxy(cert: Path, key: Path, backend_port: int):
    """TLS in front of the real server (a plain byte pipe, so HTTP and WebSocket
    both pass through): the stand-in for a server reached at an https:// address."""
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(str(cert), str(key))
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(16)

    def pipe(source, target):
        try:
            while True:
                data = source.recv(65536)
                if not data:
                    break
                target.sendall(data)
        except OSError:
            pass
        finally:
            for s in (source, target):
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

    def serve():
        while True:
            try:
                raw, _ = listener.accept()
            except OSError:
                return  # listener closed
            try:
                front = ctx.wrap_socket(raw, server_side=True)
            except (ssl.SSLError, OSError):
                raw.close()
                continue
            back = socket.create_connection(("127.0.0.1", backend_port))
            threading.Thread(target=pipe, args=(front, back), daemon=True).start()
            threading.Thread(target=pipe, args=(back, front), daemon=True).start()

    threading.Thread(target=serve, daemon=True).start()
    return listener


def main() -> int:
    work = Path(tempfile.mkdtemp(prefix="hosted-", dir=SCRATCH))
    api, web_http, web_https = free_port(), free_port(), free_port()
    servers, errors = [], []
    tls_listener = None
    try:
        RENDER = Path(os.environ.get("WARNET_RENDER_DIR") or Path(tempfile.gettempdir()) / "warnet-screens")
        RENDER.mkdir(parents=True, exist_ok=True)
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                        "-keyout", str(work / "tls.key"), "-out", str(work / "tls.crt")],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        env = dict(os.environ, WARNET_DATA_DIR=str(work / "data"), WARNET_HOST="0.0.0.0",
                   WARNET_PORT=str(api), WARNET_ADMIN_PASSWORD=PASSWORD, WARNET_LOG_LEVEL="ERROR")
        server = subprocess.Popen([PY, "run.py"], cwd=ROOT / "server", env=env, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, start_new_session=True)
        servers.append(server)
        servers.append(serve_static(web_http, None))
        servers.append(serve_static(web_https, work / "tls.key"))
        tls_listener = start_tls_proxy(work / "tls.crt", work / "tls.key", api)
        servers.append(tls_listener)
        tls_base = f"https://127.0.0.1:{tls_listener.getsockname()[1]}"
        if not wait_url(f"http://127.0.0.1:{api}/api/health"):
            print("[FAIL] the API server did not start")
            return 1
        # urllib does not trust the self-signed certificate; the proxy only has to answer
        unverified = ssl.create_default_context()
        unverified.check_hostname = False
        unverified.verify_mode = ssl.CERT_NONE
        answered = False
        for _ in range(50):
            try:
                with urllib.request.urlopen(f"{tls_base}/api/health", context=unverified, timeout=1) as r:
                    answered = r.status == 200
                    if answered:
                        break
            except Exception:
                time.sleep(0.2)
        if not answered:
            print("[FAIL] the TLS proxy in front of the API server did not answer")
            return 1

        loop = f"http://127.0.0.1:{api}"
        secure = f"https://127.0.0.1:{web_https}"
        with sync_playwright() as p:
            browser = p.chromium.launch(args=["--ignore-certificate-errors",
                                              f"--host-resolver-rules=MAP {LOCAL_NAME} 127.0.0.1"])
            ctx = browser.new_context(ignore_https_errors=True, viewport={"width": 1280, "height": 800})
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            ver = browser.version

            print(f"A. local mode (dashboard served by the FastAPI server), Chromium {ver}")
            page.goto(loop)
            page.wait_for_selector("#ls")
            check(page.input_value("#ls") == "", "server field empty = same origin")
            sign_in(page)
            check(live(page) and f"127.0.0.1:{api}" in page.inner_text("header.top"), "sign-in works, WebSocket live")

            print("B. hosted over http, server address given with ?server=")
            # the build bakes WARNET_API_BASE in as the default server address ("" when unset)
            baked = os.environ.get("WARNET_API_BASE", "")
            reset(page)
            page.goto(f"http://127.0.0.1:{web_http}/")
            page.wait_for_selector("#ls")
            check(page.input_value("#ls") == baked, f"H. WARNET_API_BASE baked in at build time prefills the field: {baked!r}")
            reset(page)
            page.goto(f"http://127.0.0.1:{web_http}/?server={loop}")
            page.wait_for_selector("#ls")
            check(page.input_value("#ls") == loop, "server field prefilled from ?server=")
            check("server=" not in page.url, "G. ?server= removed from the address bar")
            sign_in(page)
            check(live(page) and page.inner_text("header.top h1").strip() != "", "sign-in on the hosted page, WebSocket live")
            page.screenshot(path=str(RENDER / "hosted-grid.jpg"))

            print("C. hosted over https, server http://127.0.0.1 (the server PC's own browser)")
            reset(page)
            page.goto(secure)
            page.wait_for_selector("#ls")
            page.fill("#ls", loop)  # typed like a user would
            sign_in(page)
            check(live(page), "loopback http server reachable from the https page, WebSocket live")

            print("D. hosted over https, server http://localhost")
            reset(page)
            page.goto(f"{secure}/?server=http://localhost:{api}")
            page.wait_for_selector("#ls")
            sign_in(page)
            check(live(page), "'localhost' by name works as well")

            print("J. hosted over https, server behind https (TLS in front of the same server)")
            reset(page)
            page.goto(secure)
            page.wait_for_selector("#ls")
            page.fill("#ls", tls_base)
            sign_in(page)
            check(live(page) and tls_base.replace("https://", "") in page.inner_text("header.top"),
                  "sign-in over https, live link over wss://")

            print("E. hosted over https, http server on an address that is neither loopback nor local")
            reset(page)
            far = f"http://{non_local_address()}:{api}"
            page.goto(secure)
            page.wait_for_selector("#ls")
            page.fill("#ls", far)
            sign_in(page)
            page.wait_for_function("document.querySelector('#lerr').textContent.length > 0", timeout=15000)
            text = page.inner_text("#lerr")
            check("The browser did not reach" in text and "https:// address" in text, f"blocked by the browser, explained: {text[:48]!r}...")
            check(page.locator("#grid").count() == 0, "no dashboard shown for a blocked server")
            page.screenshot(path=str(RENDER / "hosted-blocked.jpg"))

            print(f"E2. hosted over https, http server on the local network (a .local name for 192.168.x.x: {LOCAL_NAME})")
            reset(page)
            page.goto(secure)
            page.wait_for_selector("#ls")
            page.fill("#ls", f"http://{LOCAL_NAME}:{api}")
            sign_in(page)
            page.wait_for_selector("#grid", timeout=15000)
            check(page.inner_text("#conn-txt") == "polling every 10 s",
                  f"requests pass, the live link is refused -> {page.inner_text('#conn-txt')!r}")
            check(page.locator("#grid .empty, #grid .card").count() > 0, "grid rendered from the server's answer")
            check("blocks the live link" in page.inner_text("#toasts"), "the user is told why there are no live updates")
            page.screenshot(path=str(RENDER / "hosted-polling.jpg"))

            print("I. hosted over https, loopback address with nothing listening")
            reset(page)
            page.goto(secure)
            page.wait_for_selector("#ls")
            page.fill("#ls", "http://127.0.0.1:9")
            sign_in(page)
            page.wait_for_function("document.querySelector('#lerr').textContent.length > 0", timeout=15000)
            check("No Warnet server answers at http://127.0.0.1:9" in page.inner_text("#lerr"), "says that nothing runs there")

            print("F. hosted over https, unreachable https server")
            reset(page)
            page.goto(secure)
            page.wait_for_selector("#ls")
            page.fill("#ls", "https://server.invalid:8443")
            sign_in(page)
            page.wait_for_function("document.querySelector('#lerr').textContent.length > 0", timeout=15000)
            check(page.locator("#grid").count() == 0 and page.locator("#login").count() == 1, "error shown on the sign-in form, page still usable")
            check(page.input_value("#ls") == "https://server.invalid:8443", "the typed address is kept for correcting")

            print("K. narrow screen (375 px): the sign-in form and the longest error stay inside the screen")
            page.set_viewport_size({"width": 375, "height": 700})
            page.fill("#ls", far)
            sign_in(page)
            page.wait_for_function("document.querySelector('#lerr').textContent.length > 0", timeout=15000)
            check("The browser did not reach" in page.inner_text("#lerr"), "the long error is shown")
            check(page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "no sideways scrolling")
            check(page.evaluate("(() => { const f = document.querySelector('#login'), e = document.querySelector('#lerr');"
                                "return f.scrollWidth <= f.clientWidth + 1 && e.scrollWidth <= e.clientWidth + 1; })()"),
                  "form and error text wrap instead of overflowing")
            box = page.locator("#login button[type=submit]").bounding_box()
            check(box["x"] >= 0 and box["x"] + box["width"] <= 375, "sign-in button inside the screen")
            page.screenshot(path=str(RENDER / "hosted-narrow.jpg"))
            page.set_viewport_size({"width": 1280, "height": 800})

            check(not errors, f"no JavaScript errors{'' if not errors else ': ' + str(errors[:2])}")
            browser.close()

        failed = sum(not ok for ok, _ in results)
        print(f"\nhosted dashboard check: {'PASS' if not failed else 'FAIL'} - {len(results) - failed} of {len(results)} checks")
        return 1 if failed else 0
    finally:
        for s in servers:
            try:
                if isinstance(s, subprocess.Popen):
                    os.killpg(s.pid, signal.SIGTERM)
                    s.wait(5)
                elif isinstance(s, socket.socket):
                    s.close()
                else:
                    s.shutdown()
            except Exception:
                pass
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
