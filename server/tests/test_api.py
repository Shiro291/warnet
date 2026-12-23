"""API + WebSocket tests (real SQLite file, real WebSocket agent, no mocks)."""
from __future__ import annotations

import sqlite3
import time

import pytest
from starlette.websockets import WebSocketDisconnect

from conftest import ADMIN_PASSWORD, ENROLL_SECRET, FakeAgent, wait_until


def _pcs(client, headers):
    return client.get("/api/pcs", headers=headers).json()["pcs"]


def _pc(client, headers, name="PC-01"):
    """The PC named `name` (default: the agent fixture's PC)."""
    for pc in _pcs(client, headers):
        if pc["name"] == name or pc["identity"] == name:
            return pc
    raise AssertionError(f"PC {name} not found")


def _tier(client, headers, name):
    return next(t for t in client.get("/api/pricing?active_only=false", headers=headers).json()["tiers"] if t["tier_name"] == name)


def _tx_count(client, headers):
    return client.get("/api/transactions", headers=headers).json()["total"]


# --- auth ---------------------------------------------------------------------
def test_health_login_and_token_protection(client):
    health = client.get("/api/health")
    assert health.status_code == 200 and health.json()["status"] == "ok"

    assert client.get("/api/pcs").status_code == 401  # no token
    assert client.post("/api/auth/login", json={"username": "admin", "password": "wrong"}).status_code == 401
    response = client.post("/api/auth/login", json={"username": "admin", "password": ADMIN_PASSWORD})
    assert response.status_code == 200
    token = response.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/auth/me", headers=headers).json()["username"] == "admin"
    assert client.get("/api/pcs", headers={"Authorization": "Bearer not.a.token"}).status_code == 401


def test_login_lockout_after_repeated_failures(client):
    for _ in range(5):
        assert client.post("/api/auth/login", json={"username": "admin", "password": "nope"}).status_code == 401
    blocked = client.post("/api/auth/login", json={"username": "admin", "password": ADMIN_PASSWORD})
    assert blocked.status_code == 429


# --- pricing ------------------------------------------------------------------
def test_pricing_is_admin_configurable_and_quoted_consistently(client, headers):
    assert [t["tier_name"] for t in client.get("/api/pricing", headers=headers).json()["tiers"]] == ["Standard", "VIP"]

    created = client.post("/api/pricing", json={"tier_name": "Promo", "price_per_hour": 3000}, headers=headers)
    assert created.status_code == 201 and created.json()["tier"]["price_per_hour"] == 3000
    assert client.post("/api/pricing", json={"tier_name": "promo", "price_per_hour": 1}, headers=headers).status_code == 409

    def quote(minutes, tier_id=None):
        url = f"/api/pricing/quote?minutes={minutes}" + (f"&tier_id={tier_id}" if tier_id is not None else "")
        return client.get(url, headers=headers).json()

    promo = _tier(client, headers, "Promo")["id"]
    assert quote(60, promo)["amount"] == 3000
    assert quote(30, promo)["amount"] == 1500
    assert quote(1, promo)["amount"] == 100          # 50 -> rounded up to the next 100
    assert quote(7, _tier(client, headers, "VIP")["id"])["amount"] == 1200   # 1166.67 -> 1200
    assert quote(90, _tier(client, headers, "Standard")["id"])["amount"] == 7500
    assert quote(120)["amount"] == 0 and quote(120)["tier"] == "Free"

    updated = client.patch(f"/api/pricing/{promo}", json={"price_per_hour": 2500, "note": "weekends"}, headers=headers)
    assert updated.status_code == 200 and updated.json()["tier"]["price_per_hour"] == 2500
    assert client.patch("/api/pricing/9999", json={"price_per_hour": 1}, headers=headers).status_code == 404

    deleted = client.delete(f"/api/pricing/{promo}", headers=headers)
    assert deleted.status_code == 200 and deleted.json()["tier"]["is_active"] is False
    assert [t["tier_name"] for t in client.get("/api/pricing", headers=headers).json()["tiers"]] == ["Standard", "VIP"]
    assert len(client.get("/api/pricing?active_only=false", headers=headers).json()["tiers"]) == 3


def test_cashier_role_cannot_change_pricing(client, headers):
    created = client.post(
        "/api/auth/users", json={"username": "kasir1", "password": "kasir123", "role": "cashier"}, headers=headers
    )
    assert created.status_code == 201
    cashier = {"Authorization": "Bearer " + client.post(
        "/api/auth/login", json={"username": "kasir1", "password": "kasir123"}).json()["access_token"]}
    assert client.post("/api/pricing", json={"tier_name": "X", "price_per_hour": 1}, headers=cashier).status_code == 403
    assert client.get("/api/pricing", headers=cashier).status_code == 200
    assert client.delete("/api/pricing/1", headers=cashier).status_code == 403


# --- agent enrollment / auth --------------------------------------------------
def test_agent_enrolls_and_gets_a_token(client):
    first = FakeAgent(client, "PC-01")
    first.start()
    enrolled = first.wait_for("enrolled")
    assert enrolled and len(enrolled["token"]) == 48
    token = enrolled["token"]
    first.close()

    second = FakeAgent(client, "PC-01", secret=None, token=token)
    second.start()
    assert second.wait_for("sync") is not None
    assert second.count("enrolled") == 0  # token was enough
    second.close()


def test_agent_with_wrong_credentials_is_rejected(client):
    bad = FakeAgent(client, "PC-09", secret="wrong")
    bad.extra_query = "&token=nope"
    bad.start()
    time.sleep(0.5)
    assert bad.count("sync") == 0
    assert any(m.get("code") == "unauthorized" for m in bad.messages)
    bad.close()


# --- sessions over the real agent WebSocket ----------------------------------
def test_full_session_flow(client, headers, agent):
    pc = _pc(client, headers, "PC-01")
    assert pc["status"] == "available" and pc["online"] and pc["session"] is None

    renamed = client.patch(f"/api/pcs/{pc['id']}", json={"name": "PC 01", "default_tier_id": _tier(client, headers, "VIP")["id"]}, headers=headers)
    assert renamed.status_code == 200 and renamed.json()["pc"]["name"] == "PC 01"
    assert client.patch(f"/api/pcs/{pc['id']}", json={"name": "  "}, headers=headers).status_code == 422

    standard = _tier(client, headers, "Standard")["id"]
    started = client.post(f"/api/pcs/{pc['id']}/sessions", json={"tier_id": standard, "minutes": 60}, headers=headers)
    assert started.status_code == 201, started.text
    body = started.json()
    assert body["transaction"]["amount_paid"] == 5000 and body["transaction"]["duration_minutes"] == 60
    assert body["session"]["tier"] == "Standard" and 3598 <= body["session"]["remaining_seconds"] <= 3600
    assert agent.locked is False and agent.session["id"] == body["session"]["id"]
    pc = _pc(client, headers)
    assert pc["status"] == "in_use" and 3596 <= pc["session"]["remaining_seconds"] <= 3600

    # starting again on a busy PC must fail and must not charge anything
    busy = client.post(f"/api/pcs/{pc['id']}/sessions", json={"tier_id": standard, "minutes": 60}, headers=headers)
    assert busy.status_code == 409 and busy.json()["code"] == "already_in_session"
    assert _tx_count(client, headers) == 1

    # heartbeats carry the active window and keep the PC online
    agent.heartbeat(active_window="Valorant", active_app="VALORANT-Win64-Shipping.exe")
    assert wait_until(lambda: _pc(client, headers)["active_window"] == "Valorant")
    pc = _pc(client, headers)
    assert pc["active_app"] == "VALORANT-Win64-Shipping.exe" and pc["agent_locked"] is False and pc["desynced"] is False

    extended = client.post(f"/api/sessions/{body['session']['id']}/extend", json={"minutes": 30}, headers=headers)
    assert extended.status_code == 201, extended.text
    assert extended.json()["transaction"]["amount_paid"] == 2500 and extended.json()["delivered"] is True
    assert 5398 <= agent.session["remaining_seconds"] <= 5400 and agent.session["minutes_added"] == 30
    assert _tx_count(client, headers) == 2

    # a heartbeat that disagrees with the server (stale remaining time) triggers a sync
    before = agent.count("sync")
    agent.remaining_override = 5
    agent.heartbeat()
    assert wait_until(lambda: agent.count("sync") > before)
    agent.remaining_override = None

    locked = client.post(f"/api/pcs/{pc['id']}/lock", headers=headers)
    assert locked.status_code == 200 and locked.json()["session_ended"] is True
    assert agent.locked is True and agent.session is None
    pc = _pc(client, headers)
    assert pc["status"] == "available" and pc["session"] is None

    # remote ping and one live screenshot from the agent
    ping = client.post(f"/api/pcs/{pc['id']}/ping", headers=headers)
    assert ping.status_code == 200 and ping.json()["rtt_ms"] >= 0
    screen = client.get(f"/api/pcs/{pc['id']}/screen", headers=headers)
    assert screen.status_code == 200 and screen.headers["content-type"] == "image/jpeg"
    assert screen.content[:2] == b"\xff\xd8"

    # the agent reports that its local timer hit zero (auto-terminate)
    free = client.post(f"/api/pcs/{pc['id']}/sessions", json={"minutes": 15}, headers=headers)
    assert free.status_code == 201 and free.json()["transaction"]["amount_paid"] == 0
    assert free.json()["transaction"]["tier"] == "Free"
    agent.heartbeat()
    agent.send({"type": "event", "event": "session_expired", "session_id": free.json()["session"]["id"]})
    assert wait_until(lambda: _pc(client, headers)["status"] == "available")
    assert _pc(client, headers)["agent_locked"] is True

    # a new free session then ends it explicitly through the session endpoint
    again = client.post(f"/api/pcs/{pc['id']}/sessions", json={"minutes": 15}, headers=headers).json()
    ended = client.post(f"/api/sessions/{again['session']['id']}/end", headers=headers)
    assert ended.status_code == 200 and ended.json()["session"]["end_reason"] == "admin_end"
    assert client.post(f"/api/sessions/{again['session']['id']}/end", headers=headers).status_code == 409
    assert client.post(f"/api/sessions/{again['session']['id']}/extend", json={"minutes": 5}, headers=headers).status_code == 409


def test_start_fails_cleanly_when_agent_does_not_confirm(client, headers):
    silent = FakeAgent(client, "PC-02", ack=False)
    silent.start()
    assert silent.wait_for("sync") is not None
    pc = _pc(client, headers, "PC-02")

    failed = client.post(f"/api/pcs/{pc['id']}/sessions", json={"tier_id": _tier(client, headers, "Standard")["id"], "minutes": 60}, headers=headers)
    assert failed.status_code == 504 and failed.json()["code"] == "agent_timeout"
    assert _tx_count(client, headers) == 0, "nothing may be charged when the unlock was not confirmed"
    pc = _pc(client, headers, "PC-02")
    assert pc["status"] == "available" and pc["session"] is None
    assert wait_until(lambda: any(e["type"] == "session_start_failed" for e in client.get(f"/api/pcs/{pc['id']}/events", headers=headers).json()["events"]))
    silent.close()


def test_expiry_is_enforced_by_the_server_janitor(client, headers, agent):
    from app.config import settings

    pc = _pc(client, headers, "PC-01")
    started = client.post(f"/api/pcs/{pc['id']}/sessions", json={"tier_id": _tier(client, headers, "Standard")["id"], "minutes": 60}, headers=headers)
    assert started.status_code == 201
    session_id = started.json()["session"]["id"]

    # shorten the session in the database to avoid waiting a real hour
    connection = sqlite3.connect(settings.database_path)
    connection.execute("UPDATE sessions SET expires_at = datetime('now', '+2 seconds') WHERE id = ?", (session_id,))
    connection.commit()
    connection.close()

    assert wait_until(lambda: _pc(client, headers)["status"] == "available", timeout=10)
    assert wait_until(lambda: agent.locked is True)
    pc = _pc(client, headers)
    assert pc["session"] is None and pc["online"]

    stored = client.get(f"/api/transactions?pc_id={pc['id']}", headers=headers).json()
    assert stored["total"] == 1  # the sale stays in the ledger


def test_pc_loses_connection_becomes_offline_and_recovers(client, headers):
    agent = FakeAgent(client, "PC-03")
    agent.start()
    assert agent.wait_for("sync") is not None
    pc = _pc(client, headers, "PC-03")
    assert pc["status"] == "available"

    agent.close()
    assert wait_until(lambda: _pc(client, headers, "PC-03")["status"] == "offline", timeout=12)
    assert client.post(f"/api/pcs/{pc['id']}/lock", headers=headers).status_code == 409
    assert client.post(f"/api/pcs/{pc['id']}/sessions", json={"minutes": 10}, headers=headers).status_code == 409
    events = client.get(f"/api/pcs/{pc['id']}/events", headers=headers).json()["events"]
    assert {"agent_connected", "agent_disconnected", "agent_offline"} <= {e["type"] for e in events}

    # reconnect with the token issued at enrollment: back online, still locked, nothing sold meanwhile
    token = next(m["token"] for m in agent.messages if m.get("type") == "enrolled")
    again = FakeAgent(client, "PC-03", secret=None, token=token)
    again.start()
    assert again.wait_for("sync") is not None
    assert _pc(client, headers, "PC-03")["status"] == "available"
    assert _tx_count(client, headers) == 0
    again.close()


def test_shutdown_is_delivered_and_closes_the_session(client, headers, agent):
    pc = _pc(client, headers, "PC-01")
    assert client.post(f"/api/pcs/{pc['id']}/shutdown", headers=headers).status_code == 200
    assert agent.wait_for("shutdown")
    started = client.post(f"/api/pcs/{pc['id']}/sessions", json={"minutes": 30}, headers=headers).json()
    result = client.post(f"/api/pcs/{pc['id']}/shutdown", json={"delay_seconds": 60, "restart": True, "message": "closed"}, headers=headers)
    assert result.status_code == 200 and result.json()["restart"] is True
    assert _pc(client, headers)["status"] == "available"
    assert client.post(f"/api/sessions/{started['session']['id']}/extend", json={"minutes": 5}, headers=headers).status_code == 409


# --- admin websocket ----------------------------------------------------------
def test_admin_websocket_streams_pc_updates(client, headers):
    token = headers["Authorization"].split()[1]
    with client.websocket_connect(f"/api/ws/admin?token={token}") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "hello" and hello["meta"]["user"]["username"] == "admin"
        assert [t["tier_name"] for t in hello["tiers"]] == ["Standard", "VIP"]
        snapshot = ws.receive_json()
        assert snapshot["type"] == "pcs" and snapshot["pcs"] == []

        agent = FakeAgent(client, "PC-01")
        agent.start()
        update = ws.receive_json()
        assert update["type"] == "pc" and update["pc"]["name"] == "PC-01"

        agent.close()
        while True:
            message = ws.receive_json()
            if message["type"] == "pc" and message["pc"]["status"] == "offline":
                break


def test_admin_websocket_requires_a_valid_token(client):
    with client.websocket_connect("/api/ws/admin?token=garbage") as ws:
        message = ws.receive_json()
        assert message["code"] == "unauthorized"
        with pytest.raises(WebSocketDisconnect) as excinfo:
            ws.receive_json()
        assert excinfo.value.code == 4401


# --- ledger, receipts, reports ------------------------------------------------
def test_ledger_receipt_and_daily_income(client, headers, agent):
    pc = _pc(client, headers, "PC-01")
    standard = _tier(client, headers, "Standard")["id"]
    for minutes in (60, 30):
        assert client.post(f"/api/pcs/{pc['id']}/sessions", json={"tier_id": standard, "minutes": minutes}, headers=headers).status_code == 201
        session_id = _pc(client, headers)["session"]["id"]
        client.post(f"/api/sessions/{session_id}/end", headers=headers)

    ledger = client.get("/api/transactions", headers=headers).json()
    assert ledger["total"] == 2
    assert [t["amount_paid"] for t in ledger["items"]] == [2500, 5000]  # newest first
    assert {t["pc_name"] for t in ledger["items"]} == {"PC-01"}
    assert client.get("/api/transactions?date=2000-01-01", headers=headers).json()["total"] == 0
    assert client.get("/api/transactions?date=not-a-date", headers=headers).status_code == 422
    assert client.get(f"/api/transactions?pc_id={pc['id']}", headers=headers).json()["total"] == 2
    assert client.get("/api/transactions?limit=1", headers=headers).json()["items"][0]["amount_paid"] == 2500

    daily = client.get("/api/reports/daily", headers=headers).json()
    assert daily["total_amount"] == 7500 and daily["transaction_count"] == 2 and daily["session_count"] == 2
    assert daily["by_tier"][0]["tier"] == "Standard" and daily["by_tier"][0]["amount"] == 7500
    assert daily["by_pc"][0]["pc_name"] == "PC-01" and sum(daily["by_hour"]) == 7500
    assert daily["timezone"] == "Asia/Jakarta"
    series = client.get("/api/reports/series?days=7", headers=headers).json()
    assert len(series["days"]) == 7 and series["total"] == 7500 and series["days"][-1]["amount"] == 7500
    assert client.get("/api/reports/daily?date=2000-01-01", headers=headers).json()["total_amount"] == 0

    export = client.get("/api/transactions/export.csv", headers=headers)
    assert export.status_code == 200 and export.headers["content-type"].startswith("text/csv")
    assert len(export.content.decode("utf-8-sig").strip().splitlines()) == 3
    assert "attachment" in export.headers["content-disposition"]

    tx_id = ledger["items"][1]["id"]
    receipt = client.get(f"/api/transactions/{tx_id}/receipt", headers=headers)
    assert receipt.status_code == 200
    text = receipt.text
    for expected in ("OFFICIAL RECEIPT", "PC Number", "PC-01", "1 h", "Rp 5.000", "Standard"):
        assert expected in text
    assert "Rp 2.500" in client.get(f"/api/transactions/{ledger['items'][0]['id']}/receipt", headers=headers).text
    token = headers["Authorization"].split()[1]
    assert client.get(f"/api/transactions/{tx_id}/receipt?token={token}").status_code == 200
    assert client.get(f"/api/transactions/{tx_id}/receipt?token=bad").status_code == 401
    assert client.get(f"/api/transactions/{tx_id}/receipt").status_code == 401
    assert client.get("/api/transactions/9999", headers=headers).status_code == 404
    assert client.get("/api/transactions/9999/receipt", headers=headers).status_code == 404


def test_pc_history_protects_the_ledger(client, headers, agent):
    pc = _pc(client, headers, "PC-01")
    client.post(f"/api/pcs/{pc['id']}/sessions", json={"minutes": 10}, headers=headers)
    assert client.delete(f"/api/pcs/{pc['id']}", headers=headers).status_code == 409

    hidden = client.patch(f"/api/pcs/{pc['id']}", json={"is_hidden": True}, headers=headers)
    assert hidden.status_code == 200
    assert [p["id"] for p in _pcs(client, headers)] == []
    assert [p["id"] for p in client.get("/api/pcs?include_hidden=true", headers=headers).json()["pcs"]] == [pc["id"]]
    assert client.post(f"/api/pcs/{pc['id']}/sessions", json={"minutes": 10}, headers=headers).status_code == 409
    client.patch(f"/api/pcs/{pc['id']}", json={"is_hidden": False}, headers=headers)


def test_meta_and_change_password(client, headers):
    meta = client.get("/api/meta", headers=headers).json()
    assert meta["cafe_name"] == "Premium Gaming" and meta["timezone"] == "Asia/Jakarta" and meta["currency_symbol"] == "Rp"
    assert client.post("/api/auth/change-password", json={"current_password": "nope", "new_password": "whatever1"}, headers=headers).status_code == 400
    assert client.post("/api/auth/change-password", json={"current_password": ADMIN_PASSWORD, "new_password": "brand-new-pw"}, headers=headers).status_code == 200
    assert client.post("/api/auth/login", json={"username": "admin", "password": "brand-new-pw"}).status_code == 200
    client.post("/api/auth/change-password", json={"current_password": "brand-new-pw", "new_password": ADMIN_PASSWORD}, headers=headers)
