"""Runtime configuration.

Every setting can be overridden with an environment variable prefixed with
``WARNET_`` (e.g. ``WARNET_AGENT_ENROLL_SECRET``) or from ``server/.env``.
"""
from __future__ import annotations

from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import URL

SERVER_DIR = Path(__file__).resolve().parent.parent

DEFAULT_ENROLL_SECRET = "change-me-before-deployment"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(SERVER_DIR / ".env"),
        env_file_encoding="utf-8",
        env_prefix="WARNET_",
        case_sensitive=False,
        extra="ignore",
    )

    # --- storage -----------------------------------------------------------
    data_dir: Path = SERVER_DIR / "data"
    """Folder holding warnet.db, secret.key and the initial admin password file."""

    # --- http --------------------------------------------------------------
    host: str = "0.0.0.0"
    port: int = 8000
    cors_origins: str = "*"
    """Comma separated list of origins allowed to call the API cross-origin.

    ``*`` (default) is safe here because the API is authenticated with a bearer token
    (not cookies) and the dashboard is often hosted on another origin (Vercel).
    Set a comma separated list to restrict it, e.g. ``https://warnet.vercel.app``."""
    log_level: str = "INFO"

    # --- admin account / auth ---------------------------------------------
    admin_username: str = "admin"
    admin_password: str | None = None
    """Password of the admin/owner account created on first start. None = generate a random one."""
    dev_username: str = "developer"
    dev_password: str | None = None
    """Password of the master developer account created on first start. None = generate a random one."""
    jwt_secret: str | None = None
    """Token signing key. None = load/create data/secret.key."""
    access_token_minutes: int = Field(default=720, ge=1, le=24 * 60 * 30)
    login_max_failures: int = 5
    login_lockout_seconds: int = 30

    # --- agents ------------------------------------------------------------
    agent_enroll_secret: str = DEFAULT_ENROLL_SECRET
    """Shared secret an agent presents the first time it connects (to obtain its own token)."""
    agent_dir: Path = SERVER_DIR.parent / "agent"
    """The client agent folder; the ready-made setup zip for gaming PCs is built from it."""
    heartbeat_interval_seconds: int = Field(default=5, ge=1, le=60)
    offline_after_seconds: int = Field(default=20, ge=2)
    """A PC is marked offline when no heartbeat arrived for this long."""
    offline_grace_seconds: int = Field(default=5, ge=0)
    """After the WebSocket drops, wait this long before showing the PC as offline (reconnect grace)."""
    stale_link_seconds: int = Field(default=60, ge=10)
    """Close a WebSocket that stopped delivering heartbeats so the agent reconnects."""
    command_timeout_seconds: float = Field(default=6.0, gt=0)
    screenshot_timeout_seconds: float = Field(default=8.0, gt=0)
    screenshot_max_width: int = Field(default=1024, ge=320, le=1920)
    screenshot_quality: int = Field(default=40, ge=10, le=90)
    event_retention_days: int = Field(default=30, ge=1)

    # --- TV kiosk / smart plugs ---------------------------------------------
    tv_pairing_minutes: int = Field(default=10, ge=1, le=60)
    """How long a TV pairing code stays valid."""
    plug_timeout_seconds: float = Field(default=3.0, gt=0, le=10)
    """HTTP timeout when talking to a Sonoff/Tasmota smart plug on the LAN."""

    # --- billing -----------------------------------------------------------
    pricing_round_to: int = Field(default=100, ge=1)
    """Computed prices are rounded to the nearest multiple of this unit (1 = no rounding)."""
    timezone: str = "Asia/Jakarta"
    """Time zone used for daily reports and receipts."""
    cafe_name: str = "Premium Gaming"
    cafe_address: str = ""
    cafe_phone: str = ""
    currency_symbol: str = "Rp"
    currency_thousands_sep: str = "."
    receipt_footer: str = "Terima kasih telah bermain di Premium Gaming!"

    @field_validator("timezone")
    @classmethod
    def _valid_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except ZoneInfoNotFoundError as exc:  # pragma: no cover - depends on tzdata
            raise ValueError(f"Unknown time zone: {value}") from exc
        return value

    @property
    def database_path(self) -> Path:
        return self.data_dir / "warnet.db"

    @property
    def database_url(self) -> str:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        return URL.create("sqlite+aiosqlite", database=str(self.database_path)).render_as_string(
            hide_password=False
        )


settings = Settings()
