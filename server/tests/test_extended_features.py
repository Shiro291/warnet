"""End-to-end tests for all BillingPS-inspired modules (100% self-hosted in WARNET)."""
from __future__ import annotations

from fastapi.testclient import TestClient


def test_open_billing_pause_resume_and_checkout(client: TestClient, headers: dict[str, str]) -> None:
    hdr = headers
    # Create a PS unit
    r = client.post("/api/pcs", json={"name": "PS5 01", "device_type": "ps"}, headers=hdr)
    assert r.status_code == 201, r.text
    pc_id = r.json()["pc"]["id"]

    # Start open billing
    r = client.post(
        f"/api/pcs/{pc_id}/sessions",
        json={"tier_id": 1, "minutes": 60, "is_open_billing": True},
        headers=hdr,
    )
    assert r.status_code == 201, r.text
    sid = r.json()["session"]["id"]
    assert r.json()["session"]["is_open_billing"] is True

    # Pause & Resume
    r = client.post(f"/api/sessions/{sid}/pause", headers=hdr)
    assert r.status_code == 200 and r.json()["session"]["is_paused"] is True
    r = client.post(f"/api/sessions/{sid}/resume", headers=hdr)
    assert r.status_code == 200 and r.json()["session"]["is_paused"] is False

    # End open billing -> generates checkout transaction
    r = client.post(f"/api/sessions/{sid}/end", json={"pay_method": "tunai"}, headers=hdr)
    assert r.status_code == 200, r.text
    assert r.json()["transaction"] is not None
    assert r.json()["transaction"]["kind"] == "open_checkout"


def test_member_voucher_save_time_and_move_unit(client: TestClient, headers: dict[str, str]) -> None:
    hdr = headers
    # Create two PS units (PS5 02 & PS4 01)
    u1 = client.post("/api/pcs", json={"name": "PS5 02", "device_type": "ps", "default_tier_id": 2}, headers=hdr).json()["pc"]
    u2 = client.post("/api/pcs", json={"name": "PS4 01", "device_type": "ps", "default_tier_id": 1}, headers=hdr).json()["pc"]

    # Create member & topup
    m = client.post("/api/members", json={"nama": "Budi", "hp": "08123456789", "tier": "Gold", "discount_pct": 10}, headers=hdr).json()["member"]
    r = client.post(f"/api/members/{m['id']}/topup", json={"amount": 100000}, headers=hdr)
    assert r.status_code == 200 and r.json()["member"]["saldo"] == 100000

    # Create voucher
    v = client.post("/api/vouchers", json={"kode": "HEMAT10", "nama": "Diskon 10%", "jenis": "persen", "nilai": 10}, headers=hdr)
    assert v.status_code == 201

    # Start session on u1 paid with member saldo
    r = client.post(
        f"/api/pcs/{u1['id']}/sessions",
        json={"tier_id": 2, "minutes": 120, "member_id": m["id"], "pay_method": "saldo"},
        headers=hdr,
    )
    assert r.status_code == 201, r.text
    sid = r.json()["session"]["id"]

    # Bonus time & reduce time
    assert client.post(f"/api/sessions/{sid}/bonus", json={"minutes": 10, "reason": "Promo"}, headers=hdr).status_code == 200
    assert client.post(f"/api/sessions/{sid}/reduce", json={"minutes": 30, "reason": "Pulang cepat"}, headers=hdr).status_code == 200

    # Move unit u1 -> u2 (rate conversion)
    mv = client.post(f"/api/sessions/{sid}/move", json={"target_pc_id": u2["id"]}, headers=hdr)
    assert mv.status_code == 200, mv.text

    # Save remaining time to member
    sv = client.post(f"/api/sessions/{sid}/save-time", json={"member_id": m["id"]}, headers=hdr)
    assert sv.status_code == 200 and sv.json()["saved_minutes"] > 0


def test_playbox_tournaments_hr_supplier_tax_analytics_and_public(client: TestClient, headers: dict[str, str]) -> None:
    hdr = headers

    # Playbox unit + rent + return
    pb_u = client.post("/api/playbox/units", json={"kode": "PB-01", "nama": "Playbox PS5", "tarif_hari": 120000}, headers=hdr).json()["unit"]
    pb_r = client.post(
        "/api/playbox/rentals",
        json={"playbox_id": pb_u["id"], "penyewa_nama": "Andi", "penyewa_hp": "0811112222", "durasi_jam": 24, "total_biaya": 120000},
        headers=hdr,
    ).json()["rental"]
    assert client.post(f"/api/playbox/rentals/{pb_r['id']}/return?denda=10000", headers=hdr).status_code == 200

    # Tournament + participants + bracket + public page
    tr = client.post("/api/tournaments", json={"nama": "Cup 2026", "game": "eFootball", "hadiah": "Rp 500rb"}, headers=hdr).json()["tournament"]
    client.post(f"/api/tournaments/{tr['id']}/participants", json={"nama": "Player A"}, headers=hdr)
    client.post(f"/api/tournaments/{tr['id']}/participants", json={"nama": "Player B"}, headers=hdr)
    assert client.post(f"/api/tournaments/{tr['id']}/generate-bracket", headers=hdr).status_code == 200
    assert client.get(f"/api/public/turnamen/{tr['slug']}").status_code == 200
    assert client.get(f"/turnamen/{tr['slug']}").status_code == 200

    # Employee + PIN absen + kasbon + payroll
    emp = client.post("/api/employees", json={"nama": "Siti", "pin_code": "4321", "gaji_pokok": 2000000}, headers=hdr).json()["employee"]
    assert client.post("/api/employees/absen", json={"employee_id": emp["id"], "pin_code": "4321"}, headers=hdr).json()["action"] == "clock_in"
    assert client.post("/api/employees/kasbon", json={"employee_id": emp["id"], "jumlah": 300000}, headers=hdr).status_code == 201
    pay = client.post("/api/employees/payroll", json={"employee_id": emp["id"], "periode": "2026-12", "bonus": 100000}, headers=hdr).json()["payroll"]
    assert pay["total_diterima"] == 1800000

    # Supplier + purchase + opname
    prod = client.post("/api/products", json={"nama": "Es Teh", "harga": 5000, "stok": 10}, headers=hdr).json()["product"]
    sup = client.post("/api/suppliers", json={"nama": "Grosir Jaya"}, headers=hdr).json()["supplier"]
    pur = client.post("/api/purchases", json={"supplier_id": sup["id"], "product_id": prod["id"], "qty": 10, "harga_satuan": 2000}, headers=hdr)
    assert pur.status_code == 201 and pur.json()["new_stok"] == 20
    assert client.post("/api/stock/opname", json={"product_id": prod["id"], "stok_fisik": 19}, headers=hdr).json()["delta"] == -1

    # Tax, Finance, Smart Analytics, Audit, Notifications, Settings, Backup, Network
    assert client.get("/api/tax/summary", headers=hdr).status_code == 200
    assert client.get("/api/tax/sptpd.csv", headers=hdr).status_code == 200
    assert client.get("/api/finance/summary", headers=hdr).status_code == 200
    assert client.get("/api/analytics/smart", headers=hdr).status_code == 200
    assert client.get("/api/audit", headers=hdr).status_code == 200
    assert client.get("/api/notifications", headers=hdr).status_code == 200
    assert client.get("/api/settings", headers=hdr).status_code == 200
    assert client.get("/api/backup/download", headers=hdr).status_code == 200
    assert client.get("/api/network/info", headers=hdr).status_code == 200

    # Public mobile portals & QR
    assert client.get("/api/public/billboard").status_code == 200
    assert client.get("/billboard").status_code == 200
    assert client.get("/booking").status_code == 200
    qr = client.get("/api/public/qr?text=http://192.168.1.10:8000")
    assert qr.status_code == 200 and "svg" in qr.text
    bulk = client.post("/api/pcs/bulk", json={"name": "VIP-PS", "count": 3, "device_type": "ps"}, headers=hdr)
    assert bulk.status_code == 201 and bulk.json()["created"] == 3
    bk = client.post("/api/public/booking", json={"customer_name": "Rudi", "customer_hp": "08999999"})
    assert bk.status_code == 201 and bk.json()["kode"].startswith("BK-")


def test_self_order_and_qris_notif_manual_vs_auto(client: TestClient, headers: dict[str, str]) -> None:
    hdr = headers
    # Create PS unit with tv_token
    pc = client.post("/api/pcs", json={"name": "PS-ORDER", "device_type": "ps", "default_tier_id": 1}, headers=hdr).json()["pc"]
    tok = client.post(f"/api/pcs/{pc['id']}/tv-token", headers=hdr).json()["tv_token"]

    # Create self-order with qris_unik
    assert client.get(f"/api/public/main/{tok}").status_code == 200
    o1 = client.post("/api/public/self-order", json={"tv_token": tok, "order_type": "session", "tier_id": 1, "minutes": 60, "pay_method": "qris_unik"}).json()["order"]
    assert o1["status"] == "pending" and 100 <= o1["unique_code"] <= 999
    amt1 = o1["total_amount"]

    # 1. Wrong webhook secret -> 403
    assert client.post("/api/public/qris-webhook", json={"package_name": "com.gojek.gopaymerchant", "title": "QRIS", "text": f"Diterima Rp {amt1}"}).status_code == 403

    sec = client.get("/api/settings", headers=hdr).json()["settings"]["qris_webhook_secret"]
    wh_hdr = {"X-Webhook-Secret": sec}

    # 2. Fake WhatsApp notification -> ignored
    fake = client.post("/api/public/qris-webhook", json={"package_name": "com.whatsapp", "title": "Budi", "text": f"Pembayaran diterima Rp {amt1}"}, headers=wh_hdr).json()
    assert fake["matched"] is False and fake["reason"].startswith("blocked_package")

    # 3. Outgoing notification -> ignored
    out = client.post("/api/public/qris-webhook", json={"package_name": "com.gojek.gopaymerchant", "title": "Transfer", "text": f"Transfer ke Budi gagal Rp {amt1}"}, headers=wh_hdr).json()
    assert out["matched"] is False and out["reason"].startswith("rejected_keyword")

    # 4. Valid notif while toggle is OFF (manual mode) -> matches, NOT auto-approved
    man = client.post("/api/public/qris-webhook", json={"package_name": "com.gojek.gopaymerchant", "title": "QRIS Masuk", "text": f"Pembayaran diterima Rp {amt1:,}".replace(",", ".")}, headers=wh_hdr).json()
    assert man["matched"] is True and man["auto_approved"] is False

    # Manual ACC -> starts session
    acc = client.post(f"/api/self-orders/{o1['id']}/approve", headers=hdr).json()["order"]
    assert acc["status"] == "approved" and acc["approved_by"].startswith("manual:")

    # 5. Turn ON auto-verify toggle -> valid notif auto-approves & extends session
    client.put("/api/settings", json={"qris_auto_verify_enabled": True}, headers=hdr)
    o2 = client.post("/api/public/self-order", json={"tv_token": tok, "order_type": "extend", "tier_id": 1, "minutes": 60, "pay_method": "qris_unik"}).json()["order"]
    amt2 = o2["total_amount"]
    auto = client.post("/api/public/qris-webhook", json={"package_name": "id.dana.business", "title": "DANA Bisnis", "text": f"Dana masuk diterima Rp {amt2:,}".replace(",", ".")}, headers=wh_hdr).json()
    assert auto["matched"] is True and auto["auto_approved"] is True and auto["order"]["status"] == "approved"

    # 6. Manual reject flow
    o3 = client.post("/api/public/self-order", json={"tv_token": tok, "order_type": "extend", "tier_id": 1, "minutes": 30, "pay_method": "tunai"}).json()["order"]
    rej = client.post(f"/api/self-orders/{o3['id']}/reject", headers=hdr).json()["order"]
    assert rej["status"] == "rejected"


def test_dynamic_qris_emvco_and_branding(client: TestClient, headers: dict[str, str]) -> None:
    from app.services.qris_dynamic import DEFAULT_QRIS_STATIC, build_dynamic_qris, crc16_ccitt

    # Static payload CRC matches exact decoded standee QRIS
    assert crc16_ccitt(DEFAULT_QRIS_STATIC[:-4]) == DEFAULT_QRIS_STATIC[-4:]
    # Dynamic payload flips 010211 -> 010212, inserts tag 54 with exact amount, valid CRC
    dyn = build_dynamic_qris(DEFAULT_QRIS_STATIC, 15123)
    assert "010212" in dyn
    assert "540515123" in dyn
    assert crc16_ccitt(dyn[:-4]) == dyn[-4:]

    # Public QRIS endpoints & static branding assets
    qp = client.get("/api/public/qris-payload?amount=15123")
    assert qp.status_code == 200
    assert qp.json()["is_dynamic"] is True
    assert qp.json()["merchant_name"] == "PREMIUM GAMING - GAME"
    assert qp.json()["nmid"] == "ID1026670759228"
    assert "540515123" in qp.json()["payload"]

    qsvg = client.get("/api/public/qris-svg?amount=15123")
    assert qsvg.status_code == 200 and "svg" in qsvg.text

    assert client.get("/static/qris.jpg").status_code == 200
    assert client.get("/static/logo.png").status_code == 200
    assert client.get("/favicon.ico").status_code == 200


def test_google_drive_oauth_device_flow_and_upload(client: TestClient, headers: dict[str, str], monkeypatch) -> None:
    import json
    from app.services import gdrive

    hdr = headers
    # Save owner's own Google OAuth Client ID & Secret
    r = client.post(
        "/api/backup/gdrive/client",
        json={"client_id": "owner-client.apps.googleusercontent.com", "client_secret": "GOCSPX-owner-secret", "keep_count": 2},
        headers=hdr,
    )
    assert r.status_code == 200 and r.json()["has_client"] is True

    calls: list[tuple[str, str]] = []

    class _FakeResp:
        def __init__(self, payload: dict) -> None:
            self._b = json.dumps(payload).encode("utf-8")
        def read(self) -> bytes:
            return self._b
        def __enter__(self):
            return self
        def __exit__(self, *args):
            return False

    def _fake_urlopen(req, timeout=15):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        method = req.get_method() if hasattr(req, "get_method") else "GET"
        calls.append((method, url))
        if "/device/code" in url:
            return _FakeResp({"device_code": "dev-123", "user_code": "ABCD-EFGH", "verification_url": "https://www.google.com/device"})
        if "/token" in url:
            return _FakeResp({"access_token": "acc-tok", "refresh_token": "ref-tok"})
        if "/userinfo" in url:
            return _FakeResp({"email": "pemilik@gmail.com"})
        if url.endswith("/drive/v3/files") and method == "POST":
            return _FakeResp({"id": "folder-99"})
        if "uploadType=multipart" in url:
            return _FakeResp({"id": "file-new"})
        if "/drive/v3/files?" in url and method == "GET":
            return _FakeResp({"files": [{"id": "file-new"}, {"id": "file-2"}, {"id": "file-old-delete"}]})
        if "/drive/v3/files/file-old-delete" in url and method == "DELETE":
            return _FakeResp({})
        raise AssertionError(f"Unexpected URL: {method} {url}")

    monkeypatch.setattr(gdrive.urllib.request, "urlopen", _fake_urlopen)

    c = client.post("/api/backup/gdrive/connect", headers=hdr)
    assert c.status_code == 200 and c.json()["user_code"] == "ABCD-EFGH"

    p = client.post("/api/backup/gdrive/poll", headers=hdr)
    assert p.status_code == 200 and p.json()["status"] == "connected" and p.json()["email"] == "pemilik@gmail.com"

    up = client.post("/api/backup/gdrive/upload", headers=hdr)
    assert up.status_code == 200 and up.json()["file_id"] == "file-new"
    assert ("DELETE", "https://www.googleapis.com/drive/v3/files/file-old-delete") in calls

    disc = client.post("/api/backup/gdrive/disconnect", headers=hdr)
    assert disc.status_code == 200 and disc.json()["connected"] is False
