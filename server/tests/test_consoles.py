"""PlayStation / TV seats (device_type ps|tv): sold by time without an agent.

The cashier gets a dashboard alarm when the time is up — there is no remote lock
for a console, so nothing agent-related may block the sale.
"""
from __future__ import annotations

from tests.conftest import ADMIN_PASSWORD, wait_until


def _create_seat(client, headers, name: str, device_type: str = "ps") -> dict:
    r = client.post("/api/pcs", json={"name": name, "device_type": device_type}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["pc"]


def test_ps_seat_lifecycle_without_agent(client, headers):
    pc = _create_seat(client, headers, "PS 01")
    assert pc["device_type"] == "ps"
    assert pc["online"] is True          # a seat is always "online"
    assert pc["status"] == "available"

    # start a session with NO agent connected — this is the whole point
    r = client.post(f"/api/pcs/{pc['id']}/sessions", json={"minutes": 1, "note": "seat"}, headers=headers)
    assert r.status_code == 201, r.text
    session = r.json()["session"]
    assert session["status"] == "active"

    # grid reflects in_use
    r = client.get("/api/pcs", headers=headers)
    seat = next(p for p in r.json()["pcs"] if p["id"] == pc["id"])
    assert seat["status"] == "in_use"

    # force lock ends the session without contacting any agent
    r = client.post(f"/api/pcs/{pc['id']}/lock", headers=headers)
    assert r.status_code == 200, r.text
    assert r.json()["session_ended"] is True

    # remote shutdown is meaningless for a console seat
    r = client.post(f"/api/pcs/{pc['id']}/shutdown", headers=headers)
    assert r.status_code == 409
    assert r.json()["code"] == "not_agent_unit"


def test_seat_expiry_broadcasts_alarm_event(client, headers):
    pc = _create_seat(client, headers, "PS 02")
    r = client.post(f"/api/pcs/{pc['id']}/sessions", json={"minutes": 1}, headers=headers)
    assert r.status_code == 201, r.text

    login = client.post("/api/auth/login", json={"username": "admin", "password": ADMIN_PASSWORD}).json()
    with client.websocket_connect("/api/ws/admin?token=" + login["access_token"]) as ws:
        assert wait_until(lambda: _seat_not_in_use(client, headers, pc["id"]), timeout=90), \
            "the janitor should close the expired session"
        # the alarm the dashboard beeps for: session ended, reason expired
        saw_expired = False
        for _ in range(30):
            m = ws.receive_json()
            if m.get("type") == "session" and m.get("event") == "ended" and m.get("reason") == "expired":
                saw_expired = True
                break
        assert saw_expired


def _seat_not_in_use(client, headers, pc_id: int) -> bool:
    r = client.get(f"/api/pcs/{pc_id}", headers=headers)
    return r.json()["pc"]["status"] != "in_use"


def test_device_type_patch_and_events(client, headers):
    pc = _create_seat(client, headers, "TV 01", "tv")
    r = client.patch(f"/api/pcs/{pc['id']}", json={"device_type": "ps"}, headers=headers)
    assert r.status_code == 200 and r.json()["pc"]["device_type"] == "ps"

    r = client.get(f"/api/pcs/{pc['id']}/events?limit=10", headers=headers)
    types = [e["type"] for e in r.json()["events"]]
    assert "unit_created" in types
