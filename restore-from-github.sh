#!/usr/bin/env bash
# Rebuild the warnet-management-system files from this repository's backup.
#   ./restore-from-github.sh          extract into this folder
#   ./restore-from-github.sh /target extract elsewhere
set -euo pipefail
cd "$(dirname "$0")"
PY=python3; command -v python3 >/dev/null 2>&1 || PY=python
exec "$PY" restore.py "${1:-}"
