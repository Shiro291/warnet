# c:\Users\fatha\OneDrive\Desktop\WARNET\tools\standby_sync.py
# Python 3 / psycopg + pg_dump / One-way Primary -> Standby Supabase mirror (zero split-brain)
"""Safe one-way Supabase fallback sync (PRIMARY -> STANDBY).

Never run active-active dual-write against two free-tier Postgres databases.
Keep ONE primary active for all writes; mirror periodically to a standby project
so failover is clean and verified without ID collisions or double-spend.

Usage:
  PRIMARY_DB_URL=postgresql://... STANDBY_DB_URL=postgresql://... python tools/standby_sync.py --check
  PRIMARY_DB_URL=postgresql://... STANDBY_DB_URL=postgresql://... python tools/standby_sync.py --sync --confirm-overwrite-standby
"""
from __future__ import annotations

import argparse
import hashlib
import os
import subprocess
import sys
import tempfile

import psycopg


def require_env(name: str) -> str:
    val = (os.environ.get(name) or "").strip()
    if not val:
        print(f"ERROR: missing environment variable {name}", file=sys.stderr)
        sys.exit(2)
    return val


def check_parity(primary_url: str, standby_url: str) -> int:
    with psycopg.connect(primary_url) as pc, psycopg.connect(standby_url) as sc:
        ptables = [
            r[0]
            for r in pc.execute(
                "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename"
            ).fetchall()
        ]
        stables = {
            r[0]
            for r in sc.execute(
                "SELECT tablename FROM pg_tables WHERE schemaname='public'"
            ).fetchall()
        }
        mismatches = []
        for t in ptables:
            if t not in stables:
                mismatches.append((t, "MISSING", -1))
                continue
            p_cnt = pc.execute(f'SELECT count(*) FROM public."{t}"').fetchone()[0]
            s_cnt = sc.execute(f'SELECT count(*) FROM public."{t}"').fetchone()[0]
            if p_cnt != s_cnt:
                mismatches.append((t, p_cnt, s_cnt))
        pii_ok = True
        for tbl, col in [("members", "hp"), ("users", "whatsapp"), ("users", "email")]:
            p_h = [
                hashlib.sha256(str(r[0] or "").encode()).hexdigest()
                for r in pc.execute(f'SELECT public.pii_dec("{col}") FROM public."{tbl}" ORDER BY id').fetchall()
            ]
            s_h = [
                hashlib.sha256(str(r[0] or "").encode()).hexdigest()
                for r in sc.execute(f'SELECT public.pii_dec("{col}") FROM public."{tbl}" ORDER BY id').fetchall()
            ]
            if p_h != s_h:
                pii_ok = False
                print(f"PII_MISMATCH: {tbl}.{col}")
        p_last_tx = pc.execute("SELECT coalesce(max(id), 0) FROM public.transactions").fetchone()[0]
        s_last_tx = sc.execute("SELECT coalesce(max(id), 0) FROM public.transactions").fetchone()[0]
        print(f"TABLES={len(ptables)} MISMATCHES={len(mismatches)} PII_OK={pii_ok} LAST_TX={p_last_tx}/{s_last_tx}")
        for m in mismatches[:20]:
            print(f"  DIFF {m[0]}: primary={m[1]} standby={m[2]}")
        return 0 if (not mismatches and pii_ok) else 1


def lock_standby_acls(primary_url: str, standby_url: str) -> None:
    with psycopg.connect(primary_url) as pc, psycopg.connect(standby_url, autocommit=True) as sc:
        fns = pc.execute(
            """
            SELECT p.proname, pg_get_function_identity_arguments(p.oid),
                   has_function_privilege('anon', p.oid, 'EXECUTE'),
                   has_function_privilege('authenticated', p.oid, 'EXECUTE'),
                   has_function_privilege('service_role', p.oid, 'EXECUTE'),
                   has_function_privilege('public', p.oid, 'EXECUTE')
            FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            WHERE n.nspname='public'
            """
        ).fetchall()
        for proname, args, a_exec, au_exec, sr_exec, pub_exec in fns:
            sig = f'public."{proname}"({args})'
            if not pub_exec:
                sc.execute(f"REVOKE ALL ON FUNCTION {sig} FROM PUBLIC")
            if not a_exec:
                sc.execute(f"REVOKE ALL ON FUNCTION {sig} FROM anon")
            if not au_exec:
                sc.execute(f"REVOKE ALL ON FUNCTION {sig} FROM authenticated")
            if sr_exec:
                sc.execute(f"GRANT EXECUTE ON FUNCTION {sig} TO service_role")
        sc.execute("ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated")
        sc.execute("NOTIFY pgrst, 'reload schema'")


def sync_primary_to_standby(primary_url: str, standby_url: str) -> int:
    skip_prefixes = (
        "CREATE SCHEMA public;",
        "ALTER SCHEMA public ",
        "COMMENT ON SCHEMA public ",
        "GRANT ",
        "REVOKE ",
        "ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin ",
    )
    with tempfile.TemporaryDirectory(prefix="arenaos_sync_") as tmpdir:
        raw_path = os.path.join(tmpdir, "primary.sql")
        clean_path = os.path.join(tmpdir, "clean.sql")
        subprocess.run(
            ["pg_dump", primary_url, "--schema=public", "--clean", "--if-exists", "--no-owner", "--format=plain", "--file", raw_path],
            check=True,
        )
        with open(raw_path, "r", encoding="utf-8") as fin, open(clean_path, "w", encoding="utf-8") as fout:
            for line in fin:
                if line.startswith(skip_prefixes):
                    continue
                fout.write(line)
        subprocess.run(["psql", standby_url, "-v", "ON_ERROR_STOP=1", "-q", "-f", clean_path], check=True)
    # Sync Vault secrets & cron jobs strictly in memory (never printed)
    with psycopg.connect(primary_url) as pc, psycopg.connect(standby_url, autocommit=True) as sc:
        for name, secret, desc in pc.execute(
            "SELECT name, decrypted_secret, description FROM vault.decrypted_secrets ORDER BY name"
        ).fetchall():
            if not sc.execute("SELECT 1 FROM vault.secrets WHERE name=%s", (name,)).fetchone():
                sc.execute("SELECT vault.create_secret(%s, %s, %s)", (secret, name, desc or ""))
        for jname, sched, cmd in pc.execute("SELECT jobname, schedule, command FROM cron.job ORDER BY jobid").fetchall():
            if not sc.execute("SELECT 1 FROM cron.job WHERE jobname=%s", (jname,)).fetchone():
                sc.execute("SELECT cron.schedule(%s, %s, %s)", (jname, sched, cmd))
    lock_standby_acls(primary_url, standby_url)
    return check_parity(primary_url, standby_url)


def main() -> int:
    ap = argparse.ArgumentParser(description="One-way Primary -> Standby Supabase mirror")
    ap.add_argument("--check", action="store_true", help="Read-only parity check")
    ap.add_argument("--sync", action="store_true", help="Overwrite standby public schema with primary")
    ap.add_argument("--confirm-overwrite-standby", action="store_true", help="Required safety flag for --sync")
    args = ap.parse_args()
    primary_url = require_env("PRIMARY_DB_URL")
    standby_url = require_env("STANDBY_DB_URL")
    if args.sync:
        if not args.confirm_overwrite_standby:
            print("ERROR: pass --confirm-overwrite-standby to run one-way sync", file=sys.stderr)
            return 2
        if primary_url == standby_url:
            print("ERROR: PRIMARY_DB_URL and STANDBY_DB_URL must differ", file=sys.stderr)
            return 2
        return sync_primary_to_standby(primary_url, standby_url)
    return check_parity(primary_url, standby_url)


if __name__ == "__main__":
    raise SystemExit(main())
