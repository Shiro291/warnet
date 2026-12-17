"""Application error type mapped to a JSON response ({"detail": ..., "code": ...})."""
from __future__ import annotations

from typing import Any


class AppError(Exception):
    status_code: int
    code: str
    message: str
    extra: dict[str, Any]

    def __init__(self, status_code: int, code: str, message: str, extra: dict[str, Any] | None = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.extra = extra or {}
