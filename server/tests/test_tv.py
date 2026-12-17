"""TV kiosk mode: status polling, call-the-cashier, 6-digit pairing, smart plugs."""
from __future__ import annotations

import pytest

from tests.conftest import ADMIN_PASSWORD, wait_until


def _create_seat(client, headers, name: str, device_type: str = "tv", **extra) -> dict:
    payload = {"name": name, "device_type": device_type}
    payload.update(extra)
    r = client.post("/api/pcs", json=payload, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["pc"]


def _issue_token(client, headers, pc_id: int) -> str:
    r = client.post(f"/api/pcs/{pc_id}/tv-token", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["tv_token"]


def test_tv_status_siaga_berjalan_habis(client, headers):
    pc = _create_seat(client, headers, "TV Kiosk 1")
    assert pc["tv_token"] is None
    token = _issue_token(client, headers, pc["id"])

    # wrong token is rejected, right token shows the waiting screen
    assert client.get("/api/tv/does-not-exist/status").status_code == 404
    r = client.get(f"/api/tv/{token}/status")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["layar"] == "siaga" and body["sisa_detik"] == 0 and body["sesi"] is None
    assert body["unit"] == "TV Kiosk 1" and "server_time_ms" in body

    # running session -> berjalan with a countdown
    r = client.post(f"/api/pcs/{pc['id']}/sessions", json={"minutes": 30}, headers=headers)
    assert r.status_code == 201, r.text
    body = client.get(f"/api/tv/{token}/status").json()
    assert body["layar"] == "berjalan"
    assert 1700 < body["sisa_detik"] <= 1800
    assert body["sesi"]["total_menit"] == 30

    # admin lock ends the session -> back to the waiting screen
    # (the "habis" screen after real expiry is covered below)
    client.post(f"/api/pcs/{pc['id']}/lock", headers=headers)
    body = client.get(f"/api/tv/{token}/status").json()
    assert body["layar"] == "siaga"


def test_tv_status_layar_habis_after_expiry(client, headers):
    pc = _create_seat(client, headers, "TV Kiosk 2")
    token = _issue_token(client, headers, pc["id"])
    r = client.post(f"/api/pcs/{pc['id']}/sessions", json={"minutes": 1}, headers=headers)
    assert r.status_code == 201, r.text
    session_id = r.json()["session"]["id"]

    assert wait_until(
        lambda: client.get(f"/api/tv/{token}/status").json().get("layar") == "habis", timeout=90
    ), "the screen should say 'habis' once the janitor closed the session as expired"

    # the ledger keeps the reason
    events = client.get(f"/api/pcs/{pc['id']}/events?limit=20", headers=headers).json()["events"]
    assert any(e["type"] == "session_expired" for e in events)


def test_call_cashier_records_event(client, headers):
    pc = _create_seat(client, headers, "TV Kiosk 3")
    token = _issue_token(client, headers, pc["id"])

    assert client.post(f"/api/tv/{token}/panggil").status_code == 204
    assert client.post("/api/tv/wrong-token/panggil").status_code == 404
    events = client.get(f"/api/pcs/{pc['id']}/events?limit=10", headers=headers).json()["events"]
    assert events[0]["type"] == "kasir_dipanggil"


def test_pairing_flow_hands_out_token_once(client, headers):
    pc = _create_seat(client, headers, "TV Kiosk 4")

    # the TV asks for a code
    r = client.post("/api/tv/pairing", json={"nama_perangkat": "Sony Bravia"})
    assert r.status_code == 200, r.text
    kode = r.json()["kode"]
    assert len(kode) == 6 and kode.isdigit()

    # still waiting before the cashier approves
    r = client.get(f"/api/tv/pairing/cek?kode={kode}")
    assert r.status_code == 200 and r.json()["status"] == "menunggu"

    # unknown code -> the TV restarts pairing
    assert client.get("/api/tv/pairing/cek?kode=000001").status_code == 404

    # the cashier sees the pending code in the list and approves it
    listed = client.get("/api/tv/pairing/daftar", headers=headers).json()["pairings"]
    assert any(p["kode"] == kode for p in listed)
    r = client.post("/api/tv/pairing/approve", json={"kode": kode, "pc_id": pc["id"]}, headers=headers)
    assert r.status_code == 200, r.text

    # the TV's next poll receives the token exactly once
    r = client.get(f"/api/tv/pairing/cek?kode={kode}")
    assert r.status_code == 200, r.text
    handed = r.json()
    assert handed["status"] == "disetujui" and handed["unit"] == "TV Kiosk 4"
    assert handed["token"] == pc["tv_token"] or handed["token"]
    token = handed["token"]

    # the same code never works again
    assert client.get(f"/api/tv/pairing/cek?kode={kode}").status_code == 404

    # and the handed-out token actually opens the status endpoint
    assert client.get(f"/api/tv/{token}/status").status_code == 200


def test_pairing_cannot_attach_to_agent_pc(client, headers, agent):
    r = client.post("/api/tv/pairing", json={"nama_perangkat": "TV"})
    kode = r.json()["kode"]
    pc_id = next(iter({p["id"] for p in client.get("/api/pcs", headers=headers).json()["pcs"]}))
    r = client.post("/api/tv/pairing/approve", json={"kode": kode, "pc_id": pc_id}, headers=headers)
    assert r.status_code == 409 and r.json()["code"] == "not_tv_unit"


def test_plug_url_validation(client, headers):
    pc = _create_seat(client, headers, "TV Kiosk 5")
    r = client.patch(f"/api/pcs/{pc['id']}", json={"plug_url": "192.168.1.50"}, headers=headers)
    assert r.status_code == 422 and r.json()["code"] == "invalid_plug_url"

    r = client.patch(f"/api/pcs/{pc['id']}", json={"plug_url": "http://192.168.1.50/"}, headers=headers)
    assert r.status_code == 200 and r.json()["pc"]["plug_url"] == "http://192.168.1.50"

    # empty string clears it
    r = client.patch(f"/api/pcs/{pc['id']}", json={"plug_url": " "}, headers=headers)
    assert r.status_code == 200 and r.json()["pc"]["plug_url"] is None

    # manual switch without a plug is a clear error
    r = client.post(f"/api/pcs/{pc['id']}/plug", json={"action": "on"}, headers=headers)
    assert r.status_code == 409 and r.json()["code"] == "no_plug"


def test_plug_power_policy_on_start_and_expiry(client, headers, monkeypatch):
    """The relay follows the session: ON when time is sold, OFF when it expires."""
    calls: list[tuple[int, bool]] = []

    async def fake_set_plug(pc, on):  # (ok, detail)
        calls.append((pc.id, on))
        return True, "Power On" if on else "Power Off"

    from app.services import plugs as plug_service
    monkeypatch.setattr(plug_service, "set_plug", fake_set_plug)

    pc = _create_seat(client, headers, "TV Kiosk 6", plug_url="http://192.168.1.99")
    token = _issue_token(client, headers, pc["id"])
    r = client.post(f"/api/pcs/{pc['id']}/sessions", json={"minutes": 1}, headers=headers)
    assert r.status_code == 201, r.text
    assert wait_until(lambda: (pc["id"], True) in calls, timeout=15), "start should switch the plug ON"

    assert wait_until(lambda: (pc["id"], False) in calls, timeout=90), "expiry should switch the plug OFF"


def test_plug_manual_endpoint(client, headers, monkeypatch):
    async def fake_set_plug(pc, on):
        return True, "Power On" if on else "Power Off"

    from app.services import plugs as plug_service
    monkeypatch.setattr(plug_service, "set_plug", fake_set_plug)

    pc = _create_seat(client, headers, "TV Kiosk 7", plug_url="http://192.168.1.98")
    r = client.post(f"/api/pcs/{pc['id']}/plug", json={"action": "on"}, headers=headers)
    assert r.status_code == 200 and r.json()["ok"] is True
    r = client.post(f"/api/pcs/{pc['id']}/plug", json={"action": "off"}, headers=headers)
    assert r.status_code == 200

    async def failing(pc, on):
        return False, "connection refused"

    monkeypatch.setattr(plug_service, "set_plug", failing)
    r = client.post(f"/api/pcs/{pc['id']}/plug", json={"action": "on"}, headers=headers)
    assert r.status_code == 502 and r.json()["code"] == "plug_failed"
