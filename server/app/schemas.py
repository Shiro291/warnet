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
    role: Literal["admin", "cashier"] = "cashier"


class SetPasswordRequest(BaseModel):
    new_password: str = Field(min_length=6, max_length=128)


class SessionStartRequest(BaseModel):
    tier_id: int | None = None  # None = free / maintenance session
    minutes: int = Field(ge=1, le=MAX_MINUTES)
    note: str | None = Field(default=None, max_length=255)


class ExtendSessionRequest(BaseModel):
    minutes: int = Field(ge=1, le=MAX_MINUTES)
    tier_id: int | None = None  # None = keep the session's tier (free sessions stay free)
    note: str | None = Field(default=None, max_length=255)


class EndSessionRequest(BaseModel):
    reason: Literal["admin_end"] = "admin_end"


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


class PCCreateRequest(BaseModel):
    """Manual unit creation (Setup tab) — for PlayStation/TV seats that have no agent.
    Agent units should instead enrol themselves with SETUP-AGENT.bat."""
    name: str = Field(min_length=1, max_length=64)
    device_type: Literal["ps", "tv"] = "ps"
    default_tier_id: int | None = None
    plug_url: str | None = Field(default=None, max_length=255)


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
