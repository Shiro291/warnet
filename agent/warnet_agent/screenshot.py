"""Screen capture for the remote view: mss -> downscale -> JPEG.

Frames are produced only when the admin asks (the dashboard polls every 5 s), never
streamed on its own.  A minimum interval between two grabs keeps a curious or buggy
dashboard from loading the PC's CPU.
"""
from __future__ import annotations

import base64
import io
import logging
import threading
import time

import mss
from PIL import Image

log = logging.getLogger("warnet.agent.screenshot")

DEFAULT_MAX_WIDTH = 1024
DEFAULT_QUALITY = 40
DEFAULT_MIN_INTERVAL_MS = 1000


class ScreenshotError(Exception):
    """No usable frame could be captured (no display, locked desktop, driver error)."""


class ScreenCapturer:
    def __init__(self, max_width: int = DEFAULT_MAX_WIDTH, quality: int = DEFAULT_QUALITY) -> None:
        self.max_width = int(max_width)
        self.quality = int(quality)
        self.min_interval = DEFAULT_MIN_INTERVAL_MS / 1000.0
        self._lock = threading.Lock()
        self._last_capture = 0.0

    def set_limits(self, max_width: int | None = None, quality: int | None = None, min_interval_ms: int | None = None) -> None:
        if max_width:
            self.max_width = int(max_width)
        if quality:
            self.quality = int(quality)
        if min_interval_ms:
            self.min_interval = max(0.0, int(min_interval_ms) / 1000.0)

    def capture(self, max_width: int | None = None, quality: int | None = None) -> dict:
        """Return {"image": JPEG bytes, "width": w, "height": h, "monitor": {...}}."""
        width_limit = max(320, min(1920, int(max_width or self.max_width)))
        jpeg_quality = max(10, min(90, int(quality or self.quality)))
        with self._lock:
            wait = self.min_interval - (time.monotonic() - self._last_capture)
            if 0 < wait < self.min_interval:
                time.sleep(wait)  # still within the rate limit: wait it out so the frame is fresh
            try:
                with mss.mss() as grabber:
                    monitors = grabber.monitors
                    # index 1 is the primary display on every platform; 0 is the union of all
                    monitor = monitors[1] if len(monitors) > 1 else monitors[0]
                    shot = grabber.grab(monitor)
                image = Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")
            except Exception as exc:  # mss raises DisplayError/OSError/ScreenShotError depending on the OS
                raise ScreenshotError(f"screen capture failed: {exc}") from exc
            self._last_capture = time.monotonic()

        if image.width > width_limit:
            height = max(1, round(image.height * width_limit / image.width))
            image = image.resize((width_limit, height), Image.LANCZOS)
        buffer = io.BytesIO()
        image.save(buffer, format="JPEG", quality=jpeg_quality)
        return {
            "image": buffer.getvalue(),
            "width": image.width,
            "height": image.height,
            "monitor": {"left": monitor["left"], "top": monitor["top"], "width": monitor["width"], "height": monitor["height"]},
        }

    def capture_base64(self, max_width: int | None = None, quality: int | None = None) -> dict:
        frame = self.capture(max_width, quality)
        frame["image_base64"] = base64.b64encode(frame.pop("image")).decode("ascii")
        return frame
