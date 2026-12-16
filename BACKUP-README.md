# Backup in this repository

This repository keeps the whole warnet-management-system (server + PC agent +
launcher + dashboard + tests) as a restorable archive, pushed automatically
from the machine that built it.

## If your local files are lost - rebuild them

1. Get this repository (clone it, or Code -> Download ZIP, and unzip).
2. Double-click `RESTORE-FROM-GITHUB.bat` (Windows) or run
   `./restore-from-github.sh` (Linux/macOS). Needs Python 3, nothing else.
3. All project files appear next to the scripts; then run `START-HERE.bat`
   (Windows) or `setup.sh` (Linux) to get the server running again.

The archive is `warnet-backup/warnet-backup.0*.b64` (6 parts). `restore.py`
glues them together, checks the sha256 checksum in
`warnet-backup/warnet-backup.sha256`, and only then extracts. A corrupted
download is reported, never half-restored.

## What is inside the archive / what is not

Inside: all source code, scripts, tests, dashboard, launcher sources.
Not inside (on purpose):

- `server/data/` - your real database (transactions, PC list) lives on the
  server machine and is not part of the code backup.
- `server/.env` and `agent/agent.cfg` - secrets. `setup.sh`/`START-HERE.bat`
  regenerate `server/.env` on first run; the agent enrollment is redone from
  the dashboard's Setup tab (or by running `agent/install.bat` on each PC).

## Keeping it up to date afterwards

After restoring, run `SYNC-TO-GITHUB.bat` (or `./sync-to-github.sh`) from the
restored folder whenever you change something. That tool uploads the plain
files (one per file) to this repository - from that point the repository
becomes a normal source tree and the `warnet-backup/` archive parts are
removed automatically.
