"""Request bodies (Pydantic). Responses are plain dicts built by serializers.py."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

MAX_MINUTES = 24 * 60
USERNAME_PATTERN = r"^[A-Za-z0-9_.-]+$"


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=6, max_length=128)


class CreateUserRequest(BaseModel):
    username: str = Field(min_length=3, max_length=32, pattern=USERNAME_PATTERN)
    password: str = Field(min_length=6, max_length=128)
    full_name: str | None = Field(default=None, max_length=128)
    role: Literal["owner", "admin", "supervisor", "cashier", "teknisi"] = "cashier"
    whatsapp: str | None = Field(default=None, max_length=32)
    branch_id: int | None = None


class SetPasswordRequest(BaseModel):
    new_password: str = Field(min_length=6, max_length=128)


class SessionStartRequest(BaseModel):
    tier_id: int | None = None  # None = free / maintenance session
    minutes: int = Field(default=60, ge=1, le=MAX_MINUTES)
    note: str | None = Field(default=None, max_length=255)
    pay_method: Literal["tunai", "qris", "transfer", "saldo"] = "tunai"
    is_open_billing: bool = False
    member_id: int | None = None
    use_saved_minutes: int = Field(default=0, ge=0, le=MAX_MINUTES)
    voucher_code: str | None = Field(default=None, max_length=32)
    discount_amount: int = Field(default=0, ge=0, le=100_000_000)
    discount_reason: str | None = Field(default=None, max_length=255)
    supervisor_pin: str | None = Field(default=None, max_length=16)
    hdmi_label: str | None = Field(default=None, max_length=64)
    split_tunai: int = Field(default=0, ge=0, le=100_000_000)
    split_qris: int = Field(default=0, ge=0, le=100_000_000)
    split_transfer: int = Field(default=0, ge=0, le=100_000_000)
    split_saldo: int = Field(default=0, ge=0, le=100_000_000)


class ExtendSessionRequest(BaseModel):
    minutes: int = Field(ge=1, le=MAX_MINUTES)
    tier_id: int | None = None  # None = keep the session's tier (free sessions stay free)
    note: str | None = Field(default=None, max_length=255)
    pay_method: Literal["tunai", "qris", "transfer", "saldo"] = "tunai"


class EndSessionRequest(BaseModel):
    reason: Literal["admin_end"] = "admin_end"
    pay_method: Literal["tunai", "qris", "transfer", "saldo"] = "tunai"
    discount_amount: int = Field(default=0, ge=0, le=100_000_000)
    discount_reason: str | None = Field(default=None, max_length=255)


class ReduceTimeRequest(BaseModel):
    minutes: int = Field(ge=1, le=MAX_MINUTES)
    reason: str | None = Field(default=None, max_length=255)


class BonusTimeRequest(BaseModel):
    minutes: int = Field(ge=1, le=MAX_MINUTES)
    reason: str | None = Field(default=None, max_length=255)


class SaveTimeRequest(BaseModel):
    member_id: int
    supervisor_pin: str | None = Field(default=None, max_length=16)


class MoveUnitRequest(BaseModel):
    target_pc_id: int


class SessionAccessoryRequest(BaseModel):
    accessory_id: int
    qty: int = Field(default=1, ge=1, le=20)
    pay_method: Literal["tunai", "qris", "transfer", "saldo"] = "tunai"


class ShutdownRequest(BaseModel):
    delay_seconds: int = Field(default=0, ge=0, le=3600)
    restart: bool = False
    message: str = Field(default="", max_length=200)


class PricingCreateRequest(BaseModel):
    tier_name: str = Field(min_length=1, max_length=64)
    price_per_hour: int = Field(ge=0, le=100_000_000)
    note: str | None = Field(default=None, max_length=255)
    sort_order: int = 0
    is_active: bool = True


class PricingUpdateRequest(BaseModel):
    tier_name: str | None = Field(default=None, min_length=1, max_length=64)
    price_per_hour: int | None = Field(default=None, ge=0, le=100_000_000)
    note: str | None = Field(default=None, max_length=255)
    sort_order: int | None = None
    is_active: bool | None = None


class PCUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=64)
    device_type: Literal["pc", "ps", "tv"] | None = None
    default_tier_id: int | None = None
    sort_order: int | None = None
    is_hidden: bool | None = None
    plug_url: str | None = Field(default=None, max_length=255)
    """Smart plug base URL (Sonoff/Tasmota). Empty string clears it."""
    catatan: str | None = Field(default=None, max_length=255)
    hdmi_ports: str | None = Field(default=None, max_length=2000)
    active_hdmi: str | None = Field(default=None, max_length=64)
    mac_address: str | None = Field(default=None, max_length=32)
    kategori: str | None = Field(default=None, max_length=32)


class PCCreateRequest(BaseModel):
    """Manual unit creation (Setup tab) — for PlayStation/TV seats that have no agent.
    Agent units should instead enrol themselves with SETUP-AGENT.bat."""
    name: str = Field(min_length=1, max_length=64)
    device_type: Literal["ps", "tv"] = "ps"
    default_tier_id: int | None = None
    plug_url: str | None = Field(default=None, max_length=255)
    kategori: str | None = Field(default=None, max_length=32)
    mac_address: str | None = Field(default=None, max_length=32)


class TVPairingStartRequest(BaseModel):
    """Sent by the TV kiosk page when it opens without a token."""
    nama_perangkat: str | None = Field(default=None, max_length=128)


class TVPairingApproveRequest(BaseModel):
    """The cashier confirms a code shown on a TV and assigns it to a unit."""
    kode: str = Field(min_length=6, max_length=6, pattern=r"^[0-9]{6}$")
    pc_id: int


class PlugActionRequest(BaseModel):
    """Manual smart-plug control from the unit dialog."""
    action: Literal["on", "off"]


# ---------- Shift (tutup kas) ----------

class ShiftOpenRequest(BaseModel):
    kas_awal: int = Field(ge=0, le=1_000_000_000)


class ShiftCloseRequest(BaseModel):
    kas_fisik: int = Field(ge=0, le=1_000_000_000)
    catatan: str | None = Field(default=None, max_length=500)
    kas_ditinggal: int | None = Field(default=None, ge=0, le=1_000_000_000)
    """Money left in the drawer for the next shift; the rest is the setoran deposit."""


# ---------- Pengeluaran (expenses) ----------

class ExpenseCreateRequest(BaseModel):
    kategori: Literal["fnb", "operasional", "sparepart", "utilitas", "gaji", "lainnya"]
    jumlah: int = Field(ge=1, le=1_000_000_000)
    keterangan: str | None = Field(default=None, max_length=255)
    sumber: Literal["laci", "rekening"] = "laci"


class ExpenseVoidRequest(BaseModel):
    alasan: str = Field(min_length=3, max_length=255)


# ---------- Products & POS ----------

class ProductCreateRequest(BaseModel):
    nama: str = Field(min_length=1, max_length=64)
    harga: int = Field(ge=0, le=1_000_000_000)
    kategori: str | None = Field(default=None, max_length=48)
    stok: int | None = Field(default=None, ge=0, le=1_000_000)  # None = not stock-tracked
    is_active: bool = True
    sort_order: int = 0


class ProductUpdateRequest(BaseModel):
    nama: str | None = Field(default=None, min_length=1, max_length=64)
    harga: int | None = Field(default=None, ge=0, le=1_000_000_000)
    kategori: str | None = Field(default=None, max_length=48)
    stok: int | None = Field(default=None, ge=0, le=1_000_000)
    is_active: bool | None = None
    sort_order: int | None = None


class PosSaleItemRequest(BaseModel):
    product_id: int
    qty: int = Field(ge=1, le=999)


class PosSaleRequest(BaseModel):
    items: list[PosSaleItemRequest] = Field(min_length=1, max_length=50)
    pay_method: Literal["tunai", "qris"] = "tunai"
    seat: str | None = Field(default=None, max_length=64)
    note: str | None = Field(default=None, max_length=255)
