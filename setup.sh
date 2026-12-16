#!/usr/bin/env bash
# Warnet ONE-CLICK (Linux/macOS, server machine).
#   first run:  creates server/.venv, installs dependencies, writes server/.env,
#               starts the server in the background, prints the dashboard URL
#   later runs: server already up -> prints/opens the dashboard URL
#   ./setup.sh --stop     stop the background server
#   ./setup.sh --status   just report
#   ./setup.sh --startup  make the server come back after a reboot (@reboot cron line)
#   ./setup.sh --remove-startup  undo --startup
set -euo pipefail
cd "$(dirname "$0")"
PORT="${WARNET_PORT:-8000}"
URL="http://127.0.0.1:$PORT"
PY=python3; command -v python3 >/dev/null 2>&1 || PY=python
command -v "$PY" >/dev/null 2>&1 || { echo "Python 3 not found - install it first."; exit 1; }

health() { curl -sf -m 3 "$URL/api/health" >/dev/null 2>&1; }

stop_server() {
  if [ -f server/.warnet-server.pid ] && kill "$(cat server/.warnet-server.pid)" 2>/dev/null; then
    rm -f server/.warnet-server.pid; echo "stopped"
  else
    echo "not running (no pid file)"
  fi
}

case "${1:-}" in
  --stop) stop_server; exit 0 ;;
  --status) if health; then echo "running: $URL"; else echo "not running"; fi; exit 0 ;;
  --startup)
    [ -x server/.venv/bin/python ] || { echo "Run ./setup.sh first - the environment is not there yet."; exit 1; }
    exec server/.venv/bin/python server/run.py install-autostart ;;
  --remove-startup)
    [ -x server/.venv/bin/python ] || { echo "Nothing to remove."; exit 0; }
    exec server/.venv/bin/python server/run.py remove-autostart ;;
esac

if health; then
  echo "Warnet server already running: $URL"
  command -v xdg-open >/dev/null 2>&1 && xdg-open "$URL" || true
  exit 0
fi

echo "=== Warnet first-time setup ==="
[ -x server/.venv/bin/python ] || { "$PY" -m venv server/.venv; }
server/.venv/bin/python -m pip install --quiet --upgrade pip
server/.venv/bin/python -m pip install --quiet -r server/requirements.txt
if [ ! -f server/.env ]; then
  SECRET="$('$PY' -c 'import secrets; print(secrets.token_hex(24))' 2>/dev/null || "$PY" -c 'import secrets; print(secrets.token_hex(24))')"
  printf 'WARNET_AGENT_ENROLL_SECRET=%s\nWARNET_CAFE_NAME=Warnet\nWARNET_TIMEZONE=Asia/Jakarta\n' "$SECRET" > server/.env
  echo "[ok] server/.env created - enrollment secret (the dashboard's Setup tab turns it into ready-made agent setups): $SECRET"
fi
(
  cd server
  nohup .venv/bin/python run.py > .warnet-server.log 2>&1 &
  echo $! > .warnet-server.pid
)
for _ in $(seq 1 60); do health && break; sleep 1; done
health || { echo "The server did not come up - see server/.warnet-server.log"; exit 1; }
echo "[ok] server is up: $URL  (log: server/.warnet-server.log, stop with: ./setup.sh --stop)"
echo "First admin password: server/data/initial-admin-password.txt (deleted after first sign-in)."
