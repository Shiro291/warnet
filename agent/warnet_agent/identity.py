"""Where the agent keeps its per-PC enrollment token.

The shared secret is only used until the server issues a token (see ``enrolled``).
The token file is optional: if it cannot be written the agent simply enrols again
with the secret on its next connection.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path

log = logging.getLogger("warnet.agent.identity")

TOKEN_FILENAME = "token"


class TokenStore:
    def __init__(self, data_dir: Path) -> None:
        self.path = Path(data_dir) / TOKEN_FILENAME
        self._token: str | None = None
        self._loaded = False

    def load(self) -> str | None:
        if self._loaded:
            return self._token
        self._loaded = True
        try:
            token = self.path.read_text(encoding="utf-8").strip()
            self._token = token or None
        except OSError:
            self._token = None
        return self._token

    def save(self, token: str | None) -> bool:
        self._token = token or None
        self._loaded = True
        if not self._token:
            try:
                self.path.unlink(missing_ok=True)
            except OSError:
                pass
            return True
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temporary = self.path.with_suffix(".tmp")
            temporary.write_text(self._token, encoding="utf-8")
            if os.name == "posix":
                os.chmod(temporary, 0o600)
            temporary.replace(self.path)
            return True
        except OSError as exc:
            log.warning("cannot save the enrollment token (%s): the agent will re-enrol on each start", exc)
            return False
