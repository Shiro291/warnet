#!/usr/bin/env bash
# Smoke test of the Rust launcher on Linux.  Builds it, then runs it on scratch
# copies that look like a fresh clone (no venv, no data, no .env) and checks:
#   first run   - creates server/.venv, installs the dependencies, writes .env,
#                 starts the server, asks the desktop to open the dashboard
#   afterwards  - the server keeps running in its own session (launcher gone)
#   second run  - only opens the dashboard, sets nothing up again
#   failures    - a dependency install without network, or the program placed
#                 outside the project folder: exit code 1 and the reason
#
#   bash tests/launcher_smoke.sh          (needs Rust: https://rustup.org, and Python 3)
#
# Scratch files go to the folder named by WARNET_TEST_TMP (default: the system
# temp folder).  Screenshots are not taken; the "open the browser" call is
# captured with a stand-in for xdg-open.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
BIN=${WARNET_LAUNCHER_BIN:-$ROOT/launcher/target/release/warnet-launcher}
W=$(mktemp -d "${WARNET_TEST_TMP:-/tmp}"/warnet-launcher-XXXXXX)
S=$W/warnet-management-system
F=$W/fail/warnet-management-system
PORT=${WARNET_PORT:-18600}
HEALTH=http://127.0.0.1:$PORT/api/health
export PIP_CACHE_DIR=${PIP_CACHE_DIR:-$W/pip-cache}
export WARNET_PORT=$PORT
pass=0; fail=0
ok() { if [ "$1" = 0 ]; then echo "  [PASS] $2"; pass=$((pass+1)); else echo "  [FAIL] $2"; fail=$((fail+1)); fi; }

stop_servers() {  # every process whose working directory is a scratch server folder
    for d in /proc/[0-9]*; do
        c=$(readlink "$d/cwd" 2>/dev/null) || continue
        [ "$c" = "$S/server" ] && kill "${d#/proc/}" 2>/dev/null
    done
    sleep 1
}
trap stop_servers EXIT

echo "=== build"
if [ ! -x "$BIN" ]; then
    command -v cargo >/dev/null 2>&1 || { echo "cargo not found - build the launcher first or set WARNET_LAUNCHER_BIN"; exit 2; }
    (cd "$ROOT/launcher" && cargo build --release 2>&1 | tail -n 3)
fi
[ -x "$BIN" ] || { echo "launcher binary missing: $BIN"; exit 2; }
ls -la "$BIN"

mkdir -p "$S" "$F" "$W/bin" "$W/fail-bin"
tar -c --exclude=.github-sync --exclude=.vercel --exclude=dist --exclude=server/data --exclude=server/.venv \
    --exclude=agent/.venv --exclude=__pycache__ --exclude=.pytest_cache --exclude=launcher/target \
    --exclude='*.pyc' --exclude=server/.env -C "$ROOT" . | tar -x -C "$S"
[ -e "$S/server/.venv" ] && { echo "the scratch copy is not clean - is there a venv outside server/.venv?"; exit 2; }
tar -c --exclude=server/.venv --exclude=server/data --exclude=server/.env -C "$S" . | tar -x -C "$F"
cp "$BIN" "$S/warnet-launcher"; cp "$BIN" "$F/warnet-launcher"; cp "$BIN" "$W/fail-bin/warnet-launcher"
# a stand-in for the desktop's "open the browser": records the address it was given
printf '#!/bin/sh\necho "$1" > "%s"\n' "$W/opened.txt" > "$W/bin/xdg-open"; chmod +x "$W/bin/xdg-open"
export PATH="$W/bin:$PATH"

echo "=== 1. first run on a fresh copy"
"$S/warnet-launcher" </dev/null >"$W/run1.log" 2>&1; rc=$?
echo "--- launcher output:"; cat "$W/run1.log"; echo "--- rc=$rc"
ok $([ $rc -eq 0 ]; echo $?) "exit code 0"
grep -q "first-time setup" "$W/run1.log"; ok $? "announces the first-time setup"
grep -q "^\[ok\] Python:" "$W/run1.log"; ok $? "found Python"
grep -q "^\[ok\] Dependencies" "$W/run1.log"; ok $? "installed the dependencies"
grep -q "^\[ok\] server/.env created" "$W/run1.log"; ok $? "wrote server/.env"
grep -q "^\[ok\] Server is up" "$W/run1.log"; ok $? "waited until the server answered"
[ -x "$S/server/.venv/bin/python" ]; ok $? "server/.venv created"
grep -Eq "^WARNET_AGENT_ENROLL_SECRET=[0-9a-f]{48}$" "$S/server/.env"; ok $? ".env holds a 48-hex-digit enrollment secret"
[ ! -e "$S/server/.warnet-server.err.log" ] || ! grep -q "ERROR\|Traceback" "$S/server/.warnet-server.err.log"
ok $? "server log holds no error (the start banner is logged at INFO level)"
[ "$(cat "$W/opened.txt")" = "http://127.0.0.1:$PORT" ]; ok $? "asked the desktop to open the dashboard URL"
sleep 1
body=$(curl -s -m 5 "$HEALTH"); code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$HEALTH")
echo "--- health: $code $body"
[ "$code" = 200 ]; ok $? "server still answers after the launcher exited"
echo "$body" | grep -q '"status":"ok"'; ok $? "health body is the Warnet server's"
sid=$(ps -o sid= -p $$ | tr -d ' ')
ss=""; ppid=""
for d in /proc/[0-9]*; do
    [ "$(readlink "$d/cwd" 2>/dev/null)" = "$S/server" ] && { ss=$(ps -o sid= -p "${d#/proc/}" | tr -d ' '); ppid=$(ps -o ppid= -p "${d#/proc/}" | tr -d ' '); }
done
echo "--- server: sid=$ss launcher shell sid=$sid ppid=$ppid"
[ -n "$ss" ] && [ "$ss" != "$sid" ]; ok $? "server runs in its own session (a closing window or terminal cannot reach it)"
[ "$ppid" = 1 ]; ok $? "server was re-parented (its launcher is gone)"
grep -q "listening on" "$S/server/.warnet-server.err.log"; ok $? "server log shows it started"
grep -q "listening on http://0.0.0.0:$PORT" "$S/server/.warnet-server.err.log"; ok $? "server listens on the launcher's port ($PORT)"
ok $(! grep -qi "firewall" "$W/run1.log"; echo $?) "no firewall step outside Windows"

echo "=== 2. second run: only opens the dashboard"
echo "" > "$W/opened.txt"
"$S/warnet-launcher" </dev/null >"$W/run2.log" 2>&1; rc=$?
echo "--- launcher output:"; cat "$W/run2.log"; echo "--- rc=$rc"
ok $([ $rc -eq 0 ]; echo $?) "exit code 0"
grep -q "already running - opening the dashboard" "$W/run2.log"; ok $? "says the server is already running"
grep -qv "Installing\|first-time setup\|Creating the server" "$W/run2.log"; ok $? "did not set anything up again"
[ "$(cat "$W/opened.txt")" = "http://127.0.0.1:$PORT" ]; ok $? "opened the dashboard"

echo "=== 3. dependency install that cannot reach the package index"
rm -f "$W/opened.txt"
stop_servers
WARNET_PORT=$((PORT + 1)); export WARNET_PORT
PIP_INDEX_URL=http://127.0.0.1:9/simple "$F/warnet-launcher" </dev/null >"$W/run3.log" 2>&1; rc=$?
head -n 5 "$W/run3.log"; echo "..."; tail -n 3 "$W/run3.log"; echo "--- rc=$rc"
[ $rc -eq 1 ]; ok $? "exit code 1"
grep -q "Installing the dependencies failed" "$W/run3.log"; ok $? "says the dependency install failed"
[ ! -e "$W/opened.txt" ]; ok $? "did not claim success / open the dashboard"
[ ! -e "$F/server/.env" ]; ok $? "went no further (no .env written)"

echo "=== 4. program not inside the project folder"
# from a cwd without a server folder, so the launcher's cwd fallback cannot
# find a project either (the test must behave the same from any cwd)
(cd "$W/fail-bin" && ./warnet-launcher </dev/null >"$W/run4.log" 2>&1); rc=$?
cat "$W/run4.log"; echo "--- rc=$rc"
[ $rc -eq 1 ]; ok $? "exit code 1"
grep -q "No server folder found" "$W/run4.log"; ok $? "says where the program must be placed"

rm -rf "$W"
echo; echo "launcher smoke test: $pass passed, $fail failed"
[ $fail -eq 0 ] && exit 0 || exit 1
