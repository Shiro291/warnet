"""Google Drive backup via OAuth 2.0 Device Code flow (drive.file scope).

Each rental owner connects their own Google account at https://google.com/device
so backups are uploaded strictly to their own Google Drive folder, never to any
developer account. Credentials live in data_dir/google-drive.json (excluded from
backup ZIPs).
"""
from __future__ import annotations

import io
import json
import os
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

from ..config import settings
from ..models import utcnow

SCOPE = "openid email https://www.googleapis.com/auth/drive.file"
OAUTH_BASE = "https://oauth2.googleapis.com"
DRIVE_API = "https://www.googleapis.com/drive/v3"
DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3"


def _state_path() -> Path:
    return settings.data_dir / "google-drive.json"


def load_state() -> dict[str, Any]:
    p = _state_path()
    if not p.exists():
        return {}
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_state(updates: dict[str, Any]) -> dict[str, Any]:
    data = load_state()
    data.update(updates)
    p = _state_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return data


def _client_creds(state: dict[str, Any]) -> tuple[str, str]:
    cid = (state.get("client_id") or os.environ.get("GOOGLE_DRIVE_CLIENT_ID") or "").strip()
    csec = (state.get("client_secret") or os.environ.get("GOOGLE_DRIVE_CLIENT_SECRET") or "").strip()
    return cid, csec


def status_summary() -> dict[str, Any]:
    st = load_state()
    cid, csec = _client_creds(st)
    return {
        "has_client": bool(cid and csec),
        "connected": bool(st.get("refresh_token")),
        "email": st.get("email"),
        "folder_id": st.get("folder_id"),
        "folder_name": st.get("folder_name"),
        "last_upload_at": st.get("last_upload_at"),
        "last_file_name": st.get("last_file_name"),
        "keep_count": int(st.get("keep_count", 4)),
    }


def _http_json(url: str, *, method: str = "GET", data: bytes | None = None, headers: dict[str, str] | None = None) -> dict[str, Any]:
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            err = json.loads(body)
        except Exception:
            err = {"error": body}
        raise RuntimeError(err.get("error_description") or err.get("error") or f"HTTP {exc.code}") from exc


def start_device_flow() -> dict[str, Any]:
    st = load_state()
    cid, csec = _client_creds(st)
    if not cid or not csec:
        raise ValueError("Isi Google OAuth Client ID & Client Secret terlebih dahulu.")
    form = urllib.parse.urlencode({"client_id": cid, "scope": SCOPE}).encode("utf-8")
    res = _http_json(
        f"{OAUTH_BASE}/device/code",
        method="POST",
        data=form,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    save_state({"pending_device_code": res.get("device_code")})
    return {
        "user_code": res["user_code"],
        "verification_url": res.get("verification_url", "https://www.google.com/device"),
        "expires_in": res.get("expires_in", 1800),
        "interval": res.get("interval", 5),
    }


def poll_device_token() -> dict[str, Any]:
    st = load_state()
    cid, csec = _client_creds(st)
    dev_code = st.get("pending_device_code")
    if not cid or not csec or not dev_code:
        raise ValueError("Tidak ada sesi pairing Google Drive yang aktif.")
    form = urllib.parse.urlencode({
        "client_id": cid,
        "client_secret": csec,
        "device_code": dev_code,
        "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
    }).encode("utf-8")
    try:
        tok = _http_json(
            f"{OAUTH_BASE}/token",
            method="POST",
            data=form,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
    except RuntimeError as exc:
        msg = str(exc)
        if "authorization_pending" in msg or "slow_down" in msg:
            return {"status": "pending"}
        raise

    access_token = tok["access_token"]
    refresh_token = tok.get("refresh_token", st.get("refresh_token"))
    userinfo = _http_json(
        "https://openidconnect.googleapis.com/v1/userinfo",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    save_state({
        "refresh_token": refresh_token,
        "email": userinfo.get("email"),
        "pending_device_code": None,
    })
    return {"status": "connected", "email": userinfo.get("email")}


def _refresh_access_token() -> str:
    st = load_state()
    cid, csec = _client_creds(st)
    rt = st.get("refresh_token")
    if not cid or not csec or not rt:
        raise ValueError("Google Drive belum terhubung.")
    form = urllib.parse.urlencode({
        "client_id": cid,
        "client_secret": csec,
        "refresh_token": rt,
        "grant_type": "refresh_token",
    }).encode("utf-8")
    tok = _http_json(
        f"{OAUTH_BASE}/token",
        method="POST",
        data=form,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    return tok["access_token"]


def _ensure_folder(access_token: str, cafe_name: str) -> str:
    st = load_state()
    if st.get("folder_id"):
        return str(st["folder_id"])
    folder_name = f"Warnet Backup - {cafe_name}"
    meta = json.dumps({
        "name": folder_name,
        "mimeType": "application/vnd.google-apps.folder",
    }).encode("utf-8")
    res = _http_json(
        f"{DRIVE_API}/files",
        method="POST",
        data=meta,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
        },
    )
    save_state({"folder_id": res["id"], "folder_name": folder_name})
    return str(res["id"])


def build_backup_zip_bytes() -> tuple[str, bytes]:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        db_file = settings.data_dir / "warnet.db"
        if db_file.exists():
            zf.write(db_file, arcname="warnet.db")
    fname = f"warnet-backup-{utcnow().strftime('%Y%m%d-%H%M')}.zip"
    return fname, buf.getvalue()


def upload_backup(cafe_name: str) -> dict[str, Any]:
    access_token = _refresh_access_token()
    folder_id = _ensure_folder(access_token, cafe_name)
    fname, zip_bytes = build_backup_zip_bytes()

    boundary = "===warnet_drive_boundary==="
    meta = json.dumps({"name": fname, "parents": [folder_id]}).encode("utf-8")
    body = (
        f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".encode("utf-8")
        + meta
        + f"\r\n--{boundary}\r\nContent-Type: application/zip\r\n\r\n".encode("utf-8")
        + zip_bytes
        + f"\r\n--{boundary}--\r\n".encode("utf-8")
    )
    uploaded = _http_json(
        f"{DRIVE_UPLOAD}/files?uploadType=multipart",
        method="POST",
        data=body,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": f"multipart/related; boundary={boundary}",
        },
    )

    # Prune old backups beyond keep_count
    st = load_state()
    keep = max(1, int(st.get("keep_count", 4)))
    q = urllib.parse.urlencode({
        "q": f"'{folder_id}' in parents and trashed = false",
        "orderBy": "createdTime desc",
        "fields": "files(id,name,createdTime)",
    })
    listed = _http_json(f"{DRIVE_API}/files?{q}", headers={"Authorization": f"Bearer {access_token}"})
    files = listed.get("files", [])
    for old in files[keep:]:
        try:
            req = urllib.request.Request(
                f"{DRIVE_API}/files/{old['id']}",
                headers={"Authorization": f"Bearer {access_token}"},
                method="DELETE",
            )
            urllib.request.urlopen(req, timeout=10).read()
        except Exception:
            pass

    now_iso = utcnow().isoformat() + "Z"
    save_state({"last_upload_at": now_iso, "last_file_name": fname})
    return {"file_id": uploaded.get("id"), "file_name": fname, "uploaded_at": now_iso}


def disconnect() -> dict[str, Any]:
    save_state({
        "refresh_token": None,
        "email": None,
        "folder_id": None,
        "folder_name": None,
        "pending_device_code": None,
    })
    return status_summary()
