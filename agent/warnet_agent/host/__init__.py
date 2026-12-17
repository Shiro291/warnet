"""Platform layer of the agent: the right implementation for the current OS."""
from .base import (
    KNOWN_APPS,
    Capabilities,
    PlatformBase,
    PlatformError,
    friendly_app_name,
    get_platform,
)

__all__ = [
    "KNOWN_APPS",
    "Capabilities",
    "PlatformBase",
    "PlatformError",
    "friendly_app_name",
    "get_platform",
]
