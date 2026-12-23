"""End-to-end tests for Unified Login, RBAC, Member Portal, Cashier QR Lookup,
Fonnte WhatsApp integration, Branches, Owner Studio (Per-Cashier Report),
Branding/Logo Upload, and Master Developer Owner Lock/Unlock."""
from __future__ import annotations

import base64
import io
import re
from unittest.mock import AsyncMock, patch

from PIL import Image
from starlette.websockets import WebSocketDisconnect

from app.config import settings
from app.services.qris_dynamic import crc16_ccitt


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _dev_login(client) -> dict[str, str]:
    pw_file = settings.data_dir / "initial-dev-password.txt"
    assert pw_file.exists(), "initial-dev-password.txt should be seeded on first start"
    match = re.search(r"Password:\s*(\S+)", pw_file.read_text(encoding="utf-8"))
    assert match, "Password line not found in initial-dev-password.txt"
    dev_pw = match.group(1)
    r = client.post("/api/auth/login", json={"username": "developer", "password": dev_pw})
    assert r.status_code == 200, r.text
    assert not pw_file.exists(), "initial-dev-password.txt must be deleted after first login"
    data = r.json()
    assert data["user"]["role"] == "developer"
    return _auth(data["access_token"])


def _tiny_png_data_url() -> str:
    buf = io.BytesIO()
    Image.new("RGBA", (32, 32), (0, 212, 255, 255)).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def test_member_signup_unified_login_and_strict_rbac(client, headers):
    # Invalid WhatsApp rejected
    bad = client.post(
        "/api/auth/register-member",
        json={"nama": "Tester", "whatsapp": "12345", "password": "secretpassword"},
    )
    assert bad.status_code == 422

    # Valid free member signup triggers Fonnte WA (mocked)
    mock_send = AsyncMock(return_value={"ok": True, "skipped": False})
    with patch("app.routers.auth.fonnte_service.send_whatsapp", mock_send):
        r = client.post(
            "/api/auth/register-member",
            json={"nama": "Raka Pratama", "whatsapp": "0812-3456-7890", "password": "memberpass123"},
        )
    assert r.status_code == 201, r.text
    reg = r.json()
    assert reg["user"]["role"] == "member"
    assert reg["user"]["whatsapp"] == "6281234567890"
    mbr_code = reg["member"]["kode"]
    assert mbr_code.startswith("MBR-")
    assert mock_send.await_count == 1
    assert mock_send.await_args.args[1] == "6281234567890"

    # Duplicate WA rejected
    dup = client.post(
        "/api/auth/register-member",
        json={"nama": "Raka Dup", "whatsapp": "6281234567890", "password": "memberpass123"},
    )
    assert dup.status_code == 409

    # Unified login accepts 08xxx, 628xxx, and MBR-XXXXXX
    for ident in ("081234567890", "6281234567890", mbr_code):
        lr = client.post("/api/auth/login", json={"username": ident, "password": "memberpass123"})
        assert lr.status_code == 200, f"failed for {ident}: {lr.text}"
        assert lr.json()["user"]["role"] == "member"

    member_token = reg["access_token"]
    m_hdr = _auth(member_token)

    # Strict backend RBAC: member blocked from ALL staff/owner/developer routes
    for path in (
        "/api/pcs",
        "/api/settings",
        "/api/members",
        "/api/self-orders",
        "/api/platform/cashier-report",
        "/api/platform/staff",
        "/api/platform/branches",
        "/api/developer/owners",
        "/api/developer/system",
    ):
        resp = client.get(path, headers=m_hdr)
        assert resp.status_code == 403, f"{path} returned {resp.status_code}, expected 403"

    # WebSocket admin stream must reject member token
    try:
        with client.websocket_connect(f"/api/ws/admin?token={member_token}") as ws:
            ws.receive_text()
            raise AssertionError("member should not connect to /api/ws/admin")
    except (WebSocketDisconnect, Exception):
        pass

    # Cashier QR lookup works for staff
    look = client.get(f"/api/members/lookup?code={mbr_code}", headers=headers)
    assert look.status_code == 200, look.text
    assert look.json()["member"]["nama"] == "Raka Pratama"
    look_wa = client.get("/api/members/lookup?code=081234567890", headers=headers)
    assert look_wa.status_code == 200
    assert look_wa.json()["member"]["kode"] == mbr_code


def test_member_portal_live_saved_minutes_saldo_fnb_and_qris(client, headers):
    # Create units, product, and open a shift so drawer accounting is tested
    ps1 = client.post("/api/pcs", json={"name": "PS-01", "device_type": "ps"}, headers=headers).json()["pc"]
    ps2 = client.post("/api/pcs", json={"name": "PS-02", "device_type": "ps"}, headers=headers).json()["pc"]
    tiers = client.get("/api/pricing", headers=headers).json()["tiers"]
    std_tier = tiers[0]
    prod = client.post(
        "/api/products",
        json={"nama": "Es Teh Manis", "harga": 5000, "stok": 10},
        headers=headers,
    ).json()["product"]
    shift = client.post("/api/shifts", json={"kas_awal": 50000}, headers=headers).json()["shift"]

    # Register member and give saved_minutes + saldo via admin
    reg = client.post(
        "/api/auth/register-member",
        json={"nama": "Siti Gamer", "whatsapp": "081398765432", "password": "password123"},
    ).json()
    m_hdr = _auth(reg["access_token"])
    mbr_id = reg["member"]["id"]
    top = client.post(f"/api/members/{mbr_id}/topup", json={"amount": 50000}, headers=headers)
    assert top.status_code == 200

    # Start a paid session on PS-02 and save remaining time into Siti's member account
    s2 = client.post(
        f"/api/pcs/{ps2['id']}/sessions",
        json={"tier_id": std_tier["id"], "minutes": 90, "pay_method": "tunai"},
        headers=headers,
    ).json()
    sv = client.post(
        f"/api/sessions/{s2['session']['id']}/save-time",
        json={"member_id": mbr_id},
        headers=headers,
    )
    assert sv.status_code == 200, sv.text
    saved_before = sv.json()["member_saved_total"]
    assert saved_before >= 88

    # Member sees live status of all units (PS-01 free, PS-02 free again)
    live = client.get("/api/member/live", headers=m_hdr)
    assert live.status_code == 200, live.text
    unit_names = {u["name"] for u in live.json()["units"]}
    assert {"PS-01", "PS-02"} <= unit_names

    # Place saved_minutes order for 30 min on PS-01 (must be EXACTLY 30 min, Rp0, not +1 min!)
    with patch("app.routers.self_orders.fonnte_service.send_whatsapp", AsyncMock(return_value={"ok": True})):
        ord_saved = client.post(
            "/api/member/order",
            json={
                "pc_id": ps1["id"],
                "order_type": "session",
                "tier_id": std_tier["id"],
                "minutes": 30,
                "pay_method": "saved_minutes",
            },
            headers=m_hdr,
        )
    assert ord_saved.status_code == 201, ord_saved.text
    assert ord_saved.json()["auto_approved"] is True
    assert ord_saved.json()["member"]["saved_minutes"] == saved_before - 30
    ps1_after = client.get("/api/member/live", headers=m_hdr).json()["units"]
    u1 = next(u for u in ps1_after if u["id"] == ps1["id"])
    assert u1["status"] == "in_use"
    assert 1700 <= u1["remaining_seconds"] <= 1810  # exact 30m, NOT 31m!

    # Extend PS-01 using saldo
    with patch("app.routers.self_orders.fonnte_service.send_whatsapp", AsyncMock(return_value={"ok": True})):
        ord_ext = client.post(
            "/api/member/order",
            json={
                "pc_id": ps1["id"],
                "order_type": "extend",
                "tier_id": std_tier["id"],
                "minutes": 60,
                "pay_method": "saldo",
            },
            headers=m_hdr,
        )
    assert ord_ext.status_code == 201, ord_ext.text
    assert ord_ext.json()["auto_approved"] is True

    # Order F&B using saldo
    with patch("app.routers.self_orders.fonnte_service.send_whatsapp", AsyncMock(return_value={"ok": True})):
        ord_fnb = client.post(
            "/api/member/order",
            json={
                "pc_id": ps1["id"],
                "order_type": "fnb",
                "items": [{"product_id": prod["id"], "qty": 2}],
                "pay_method": "saldo",
            },
            headers=m_hdr,
        )
    assert ord_fnb.status_code == 201, ord_fnb.text
    assert ord_fnb.json()["auto_approved"] is True

    # Shift cash drawer must NOT include saldo or saved_minutes!
    active_sh = client.get("/api/shifts/active", headers=headers).json()["shift"]
    expected_cash = 50000 + s2["transaction"]["amount_paid"]  # kas_awal + PS-02 tunai ONLY
    assert active_sh["kas_seharusnya"] == expected_cash, f"got {active_sh['kas_seharusnya']} != {expected_cash}"
    assert active_sh["fnb_tunai"] == 0
    assert active_sh["fnb_non_tunai"] == 10000

    # Place QRIS order -> dynamic EMVCo CRC-16 valid -> cancel pending order
    ord_q = client.post(
        "/api/member/order",
        json={
            "pc_id": ps2["id"],
            "order_type": "session",
            "tier_id": std_tier["id"],
            "minutes": 60,
            "pay_method": "qris_unik",
        },
        headers=m_hdr,
    )
    assert ord_q.status_code == 201, ord_q.text
    qo = ord_q.json()
    assert 100 <= qo["order"]["unique_code"] <= 999
    payload_str = qo["qris_payload"]
    assert payload_str and payload_str[-4:] == crc16_ccitt(payload_str[:-4])

    can = client.post(f"/api/member/orders/{qo['order']['id']}/cancel", headers=m_hdr)
    assert can.status_code == 200
    assert can.json()["order"]["status"] == "rejected"

    # Member me contains mutasi and orders
    me = client.get("/api/member/me", headers=m_hdr).json()
    assert len(me["orders"]) == 4
    assert len(me["mutasi"]) >= 4


def test_owner_studio_cashier_report_branding_fonnte_and_developer_lock(client, headers):
    dev_hdr = _dev_login(client)

    # Owner cannot access developer panel
    assert client.get("/api/developer/owners", headers=headers).status_code == 403
    assert client.get("/api/developer/system", headers=headers).status_code == 403

    # Developer creates a new white-label Owner
    ow_r = client.post(
        "/api/developer/owners",
        json={
            "username": "owner_andi",
            "password": "ownerpassword",
            "full_name": "Andi Wijaya",
            "brand_name": "Andi Gaming Lounge",
            "whatsapp": "081122334455",
        },
        headers=dev_hdr,
    )
    assert ow_r.status_code == 201, ow_r.text
    owner_id = ow_r.json()["owner"]["id"]
    ow_login = client.post("/api/auth/login", json={"username": "owner_andi", "password": "ownerpassword"})
    assert ow_login.status_code == 200
    ow_hdr = _auth(ow_login.json()["access_token"])

    # Owner creates branch and two cashiers (kasir_a, kasir_b)
    br = client.post(
        "/api/platform/branches",
        json={"kode": "CAB2", "nama": "Cabang Barat", "alamat": "Jl. Merdeka 10", "whatsapp": "081200001111"},
        headers=ow_hdr,
    )
    assert br.status_code == 201, br.text
    branch_id = br.json()["branch"]["id"]

    ka = client.post(
        "/api/platform/staff",
        json={"username": "kasir_a", "password": "kasirpassword", "role": "cashier", "branch_id": branch_id},
        headers=ow_hdr,
    )
    kb = client.post(
        "/api/platform/staff",
        json={"username": "kasir_b", "password": "kasirpassword", "role": "cashier", "branch_id": branch_id},
        headers=ow_hdr,
    )
    assert ka.status_code == 201 and kb.status_code == 201

    ka_hdr = _auth(client.post("/api/auth/login", json={"username": "kasir_a", "password": "kasirpassword"}).json()["access_token"])
    kb_hdr = _auth(client.post("/api/auth/login", json={"username": "kasir_b", "password": "kasirpassword"}).json()["access_token"])

    # Owner configures Fonnte token; cashier must see masked token & cannot access owner endpoints
    up_b = client.put(
        "/api/platform/branding",
        json={"cafe_name": "Andi Gaming Pro", "primary_color": "#00e5ff", "accent_color": "#ff22bb", "fonnte_enabled": True, "fonnte_token": "SECRET_FONNTE_TOKEN_123"},
        headers=ow_hdr,
    )
    assert up_b.status_code == 200
    st_cashier = client.get("/api/settings", headers=ka_hdr)
    assert st_cashier.status_code == 200
    assert st_cashier.json()["settings"]["fonnte_token"] == "********"
    assert client.put("/api/settings", json={"cafe_name": "Hacked"}, headers=ka_hdr).status_code == 403
    assert client.get("/api/platform/cashier-report", headers=ka_hdr).status_code == 403

    # Upload custom logo
    lg = client.post("/api/platform/logo", json={"data_url": _tiny_png_data_url()}, headers=ow_hdr)
    assert lg.status_code == 200, lg.text
    lg_file = client.get("/api/platform/logo-file")
    assert lg_file.status_code == 200 and lg_file.headers["content-type"] == "image/png"

    # Fonnte test endpoint (mocked)
    with patch("app.routers.platform.fonnte_service.send_whatsapp", AsyncMock(return_value={"ok": True})) as m_wa:
        tf = client.post("/api/platform/fonnte/test", json={"whatsapp": "081234567890"}, headers=ow_hdr)
    assert tf.status_code == 200 and tf.json()["ok"] is True
    assert m_wa.await_count == 1

    # Kasir A and Kasir B make separate sales; Owner's Per-Cashier Report separates them accurately
    ps_a = client.post("/api/pcs", json={"name": "PS-A", "device_type": "ps"}, headers=ow_hdr).json()["pc"]
    ps_b = client.post("/api/pcs", json={"name": "PS-B", "device_type": "ps"}, headers=ow_hdr).json()["pc"]
    tier = client.get("/api/pricing", headers=ow_hdr).json()["tiers"][0]
    tx_a = client.post(f"/api/pcs/{ps_a['id']}/sessions", json={"tier_id": tier["id"], "minutes": 60, "pay_method": "tunai"}, headers=ka_hdr).json()["transaction"]
    tx_b = client.post(f"/api/pcs/{ps_b['id']}/sessions", json={"tier_id": tier["id"], "minutes": 120, "pay_method": "qris"}, headers=kb_hdr).json()["transaction"]

    rep = client.get("/api/platform/cashier-report", headers=ow_hdr)
    assert rep.status_code == 200, rep.text
    by_name = {c["cashier"]: c for c in rep.json()["cashiers"]}
    assert by_name["kasir_a"]["tunai"] == tx_a["amount_paid"]
    assert by_name["kasir_b"]["qris"] == tx_b["amount_paid"]
    assert by_name["kasir_b"]["grand_total"] > by_name["kasir_a"]["grand_total"]

    # Developer closes owner access -> BOTH owner AND owner's cashier immediately locked out!
    off = client.patch(f"/api/developer/owners/{owner_id}", json={"is_active": False}, headers=dev_hdr)
    assert off.status_code == 200
    assert client.get("/api/platform/cashier-report", headers=ow_hdr).status_code in (401, 403)
    assert client.get("/api/pcs", headers=ka_hdr).status_code in (401, 403)
    assert client.post("/api/auth/login", json={"username": "kasir_a", "password": "kasirpassword"}).status_code == 403

    # Developer re-opens owner access -> BOTH work again!
    on = client.patch(f"/api/developer/owners/{owner_id}", json={"is_active": True}, headers=dev_hdr)
    assert on.status_code == 200
    assert client.post("/api/auth/login", json={"username": "owner_andi", "password": "ownerpassword"}).status_code == 200
    assert client.post("/api/auth/login", json={"username": "kasir_a", "password": "kasirpassword"}).status_code == 200

    # Developer system summary works
    sys_info = client.get("/api/developer/system", headers=dev_hdr)
    assert sys_info.status_code == 200
    assert sys_info.json()["owners"] >= 2
    assert sys_info.json()["branches"] >= 1
    assert sys_info.json()["fonnte_configured"] is True
