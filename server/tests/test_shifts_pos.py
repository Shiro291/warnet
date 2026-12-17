"""Shift (tutup kas), pengeluaran and POS F&B: the cashier's day end-to-end."""
from __future__ import annotations

from tests.conftest import ADMIN_PASSWORD


def _login(client, username="admin", password=ADMIN_PASSWORD):
    r = client.post("/api/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _create_seat(client, headers, name: str, device_type: str = "ps") -> dict:
    r = client.post("/api/pcs", json={"name": name, "device_type": device_type}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["pc"]


def _open_shift(client, headers, kas_awal: int = 50000) -> dict:
    r = client.post("/api/shifts", json={"kas_awal": kas_awal}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


def _sell_time(client, headers, pc_id: int, minutes: int = 60, pay: str = "tunai") -> dict:
    tiers = client.get("/api/pricing", headers=headers).json()["tiers"]
    tier_id = next(t["id"] for t in tiers if t["tier_name"] == "Standard")
    r = client.post(
        f"/api/pcs/{pc_id}/sessions",
        json={"minutes": minutes, "pay_method": pay, "tier_id": tier_id},
        headers=headers,
    )
    assert r.status_code == 201, r.text
    out = r.json()
    # the unit is free for the next sale again (the ledger row already exists)
    client.post(f"/api/sessions/{out['session']['id']}/end", headers=headers)
    return out


def _create_product(client, headers, nama: str, harga: int, stok: int | None = None) -> dict:
    payload = {"nama": nama, "harga": harga}
    if stok is not None:
        payload["stok"] = stok
    r = client.post("/api/products", json=payload, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["product"]


def _sell_pos(client, headers, items, pay="tunai", seat=None) -> dict:
    r = client.post(
        "/api/pos/sale",
        json={"items": items, "pay_method": pay, "seat": seat},
        headers=headers,
    )
    return r


# ---------- shift open / close ----------

def test_shift_open_active_and_double_open(client, headers):
    assert client.get("/api/shifts/active", headers=headers).json()["shift"] is None
    shift = _open_shift(client, headers, 50000)["shift"]
    assert shift["kas_awal"] == 50000 and shift["status"] == "buka"

    active = client.get("/api/shifts/active", headers=headers).json()["shift"]
    assert active["id"] == shift["id"]
    assert active["kas_seharusnya"] == 50000  # nothing sold yet

    again = client.post("/api/shifts", json={"kas_awal": 0}, headers=headers)
    assert again.status_code == 409


def test_sales_outside_shift_have_no_shift_id(client, headers):
    pc = _create_seat(client, headers, "PS Luar")
    tx = _sell_time(client, headers, pc["id"])["transaction"]
    assert tx["shift_id"] is None and tx["pay_method"] == "tunai"


def test_tutup_kas_computes_seharusnya_and_selisih(client, headers):
    pc = _create_seat(client, headers, "PS 01")
    _open_shift(client, headers, 100000)
    # 2 x 5000/h x 1h sewa tunai + 1 x 5000 sewa QRIS (bukan uang laci)
    _sell_time(client, headers, pc["id"], 60, "tunai")
    _sell_time(client, headers, pc["id"], 60, "tunai")
    _sell_time(client, headers, pc["id"], 60, "qris")
    # F&B: 2x es teh 5000 tunai + 1x kopi 7000 QRIS
    teh = _create_product(client, headers, "Es Teh", 5000)
    kopi = _create_product(client, headers, "Kopi", 7000)
    r = _sell_pos(client, headers, [{"product_id": teh["id"], "qty": 2}], pay="tunai", seat="PS 01")
    assert r.status_code == 201, r.text
    r = _sell_pos(client, headers, [{"product_id": kopi["id"], "qty": 1}], pay="qris")
    assert r.status_code == 201, r.text
    # pengeluaran laci 3000 + rekening 2000
    r = client.post("/api/expenses", json={"kategori": "fnb", "jumlah": 3000, "sumber": "laci", "keterangan": "galon"}, headers=headers)
    assert r.status_code == 201, r.text
    r = client.post("/api/expenses", json={"kategori": "utilitas", "jumlah": 2000, "sumber": "rekening"}, headers=headers)
    assert r.status_code == 201, r.text

    shift_id = client.get("/api/shifts/active", headers=headers).json()["shift"]["id"]
    # seharusnya = 100000 + 10000 sewa tunai + 10000 F&B tunai - 3000 laci = 117000
    r = client.post(f"/api/shifts/{shift_id}/tutup", json={"kas_fisik": 117000, "kas_ditinggal": 20000}, headers=headers)
    assert r.status_code == 200, r.text
    rep = r.json()
    assert rep["kas_seharusnya"] == 117000
    assert rep["selisih"] == 0
    assert rep["setoran"] == 97000 and rep["kas_ditinggal"] == 20000
    assert rep["omzet"] == 10000 + 5000 + 10000 + 7000  # sewa + F&B, tunai+qris
    assert "TUTUP KAS" in rep["wa_text"] and "Setoran" in rep["wa_text"]

    # after close: no active shift, new sales belong to no shift
    assert client.get("/api/shifts/active", headers=headers).json()["shift"] is None
    tx = _sell_time(client, headers, pc["id"])["transaction"]
    assert tx["shift_id"] is None


def test_tutup_kas_selisih_needs_catatan(client, headers):
    _open_shift(client, headers, 10000)
    shift_id = client.get("/api/shifts/active", headers=headers).json()["shift"]["id"]
    r = client.post(f"/api/shifts/{shift_id}/tutup", json={"kas_fisik": 9000}, headers=headers)
    assert r.status_code == 422
    assert "selisih" in r.json()["detail"].lower()
    r = client.post(
        f"/api/shifts/{shift_id}/tutup",
        json={"kas_fisik": 9000, "catatan": "kembalian kurang seribu"},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    assert r.json()["selisih"] == -1000
    # double close is refused
    r = client.post(f"/api/shifts/{shift_id}/tutup", json={"kas_fisik": 9000}, headers=headers)
    assert r.status_code == 409


def test_shift_history_and_struk(client, headers):
    _open_shift(client, headers, 50000)
    pc = _create_seat(client, headers, "PS 02")
    _sell_time(client, headers, pc["id"], 120)
    shift_id = client.get("/api/shifts/active", headers=headers).json()["shift"]["id"]
    client.post(f"/api/shifts/{shift_id}/tutup", json={"kas_fisik": 60000}, headers=headers)

    r = client.get("/api/shifts", headers=headers)
    assert r.status_code == 200
    rows = r.json()["shifts"]
    assert len(rows) == 1
    assert rows[0]["sewa"] == 10000 and rows[0]["selisih"] == 0

    token = headers["Authorization"].split(" ", 1)[1]
    r = client.get(f"/api/shifts/{shift_id}/struk?token={token}")
    assert r.status_code == 200
    assert "LAPORAN TUTUP KAS" in r.text and "Rp" in r.text


# ---------- POS & stok ----------

def test_pos_stock_guard_and_decrement(client, headers):
    teh = _create_product(client, headers, "Es Teh Jumbo", 6000, stok=5)
    unlimited = _create_product(client, headers, "Tisu", 2000)  # stok NULL = tak dilacak

    r = _sell_pos(client, headers, [{"product_id": teh["id"], "qty": 3}])
    assert r.status_code == 201, r.text
    assert r.json()["sale"]["total"] == 18000
    assert r.json()["sale"]["items"][0]["qty"] == 3

    # stock left: 2 -> selling 3 is refused with the cashier-friendly message
    r = _sell_pos(client, headers, [{"product_id": teh["id"], "qty": 3}])
    assert r.status_code == 409
    assert "tidak cukup" in r.json()["detail"] and "sisa 2" in r.json()["detail"]

    # duplicate lines are merged before the stock check: 1 + 1 of 2 is fine
    r = _sell_pos(client, headers, [{"product_id": teh["id"], "qty": 1}, {"product_id": teh["id"], "qty": 1}])
    assert r.status_code == 201, r.text
    r = _sell_pos(client, headers, [{"product_id": teh["id"], "qty": 1}])
    assert r.status_code == 409

    # unlimited product still sells
    for _ in range(3):
        assert _sell_pos(client, headers, [{"product_id": unlimited["id"], "qty": 1}]).status_code == 201

    product = client.get("/api/products", headers=headers).json()["products"]
    by_name = {p["nama"]: p for p in product}
    assert by_name["Es Teh Jumbo"]["stok"] == 0
    assert by_name["Tisu"]["stok"] is None


def test_pos_sale_ties_to_open_shift(client, headers):
    _open_shift(client, headers, 0)
    teh = _create_product(client, headers, "Kopi Susu", 8000)
    r = _sell_pos(client, headers, [{"product_id": teh["id"], "qty": 1}], pay="tunai")
    assert r.status_code == 201, r.text
    sale = r.json()["sale"]
    assert sale["shift_id"] == client.get("/api/shifts/active", headers=headers).json()["shift"]["id"]
    assert sale["cashier"] == "admin"

    recent = client.get("/api/pos/sales", headers=headers).json()["sales"]
    assert recent[0]["total"] == 8000 and recent[0]["items"][0]["nama"] == "Kopi Susu"


def test_product_admin_guards_and_updates(client, headers):
    teh = _create_product(client, headers, "Mie Instan", 3500, stok=10)
    dup = client.post("/api/products", json={"nama": "Mie Instan", "harga": 3500}, headers=headers)
    assert dup.status_code == 409

    r = client.patch(f"/api/products/{teh['id']}", json={"harga": 4000, "stok": 20}, headers=headers)
    assert r.status_code == 200 and r.json()["product"]["harga"] == 4000

    r = client.delete(f"/api/products/{teh['id']}", headers=headers)
    assert r.status_code == 200 and r.json()["product"]["is_active"] is False
    # inactive product cannot be sold
    r = _sell_pos(client, headers, [{"product_id": teh["id"], "qty": 1}])
    assert r.status_code == 409


# ---------- pengeluaran ----------

def test_expense_needs_shift_for_laci_and_void_flow(client, headers):
    # drawer expense without an open shift makes no sense for tutup kas
    r = client.post("/api/expenses", json={"kategori": "fnb", "jumlah": 1000, "sumber": "laci"}, headers=headers)
    assert r.status_code == 409

    _open_shift(client, headers, 20000)
    r = client.post("/api/expenses", json={"kategori": "sparepart", "jumlah": 5000, "sumber": "laci", "keterangan": "joystick"}, headers=headers)
    assert r.status_code == 201, r.text
    expense = r.json()["expense"]

    active = client.get("/api/shifts/active", headers=headers).json()["shift"]
    assert active["pengeluaran_laci"] == 5000
    assert active["kas_seharusnya"] == 15000

    r = client.post(f"/api/expenses/{expense['id']}/batal", json={"alasan": "salah ketik jumlah"}, headers=headers)
    assert r.status_code == 200 and r.json()["expense"]["status"] == "batal"

    active = client.get("/api/shifts/active", headers=headers).json()["shift"]
    assert active["pengeluaran_laci"] == 0 and active["kas_seharusnya"] == 20000


# ---------- daily report includes F&B ----------

def test_daily_report_sewa_fnb_grand_total(client, headers):
    pc = _create_seat(client, headers, "PS 03")
    _sell_time(client, headers, pc["id"], 60)  # 5000 sewa
    teh = _create_product(client, headers, "Es Jeruk", 4000)
    _sell_pos(client, headers, [{"product_id": teh["id"], "qty": 2}])  # 8000 F&B

    d = client.get("/api/reports/daily", headers=headers).json()
    assert d["total_amount"] == 5000
    assert d["fnb_amount"] == 8000 and d["fnb_count"] == 1
    assert d["grand_total"] == 13000
