# Warnet Launcher (Rust)

One file, zero external crates: a single program that turns any clone of the
`warnet-management-system` repository into a working system.

- **First run** — finds Python, creates `server/.venv`, installs the server
  dependencies, writes `server/.env` with a fresh enrollment secret, starts the
  server in the background with no window (logs in `server/.warnet-server.log`)
  and opens the dashboard in the browser. On Windows it also opens the TCP port
  in the firewall when it is run as administrator (best effort; otherwise it
  says so) and installs the auto-start (the server comes back after every
  reboot; undo with `START-HERE.bat /remove-startup`).
- **Every later run** — the server is already up, so it just opens the
  dashboard.
- **When something fails** (no Python, no internet during the install, the
  program placed outside the project folder) — the reason stays on the screen
  and the exit code is 1; 0 means the dashboard was opened.

Build it where you want to use it (Rust from https://rustup.org):

```
cd launcher
cargo build --release
# Windows: copy target\release\warnet-launcher.exe into the
# warnet-management-system folder (next to "server") and double-click it.
# Linux/macOS: copy target/release/warnet-launcher there the same way.
```

Python is still needed on the server PC (the launcher looks for it and says
how to install it when it is missing); the server itself stays Python
(FastAPI). `START-HERE.bat` (Windows) or `setup.sh` (Linux) do the same job
without Rust.

What is verified: the launcher compiles without warnings, its Windows-only
parts type-check for the Windows target, and on Linux it passes
`tests/launcher_smoke.sh` (27 checks: first run, server outliving the
launcher, second run, failure paths). It has not been run on Windows.

A full Rust rewrite of the server and agent is a separate decision — see the
repository README.
