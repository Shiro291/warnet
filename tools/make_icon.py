"""Regenerates the agent icons (they are binary, so the repository stores this
generator instead of the files themselves):

    python tools/make_icon.py

Writes  agent/warnet.ico               (the .exe and taskbar icon)
        agent/warnet_agent/warnet.png  (the lock-screen window icon)

Called automatically by agent/build.bat when the icons are missing.
Needs Pillow: pip install Pillow   (already in agent/requirements.txt)
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ICO = ROOT / "agent" / "warnet.ico"
PNG = ROOT / "agent" / "warnet_agent" / "warnet.png"

BASE = 1024
NAVY = (11, 18, 32, 255)
NAVY_LIGHT = (21, 46, 84, 255)
GREEN = (34, 197, 94, 255)
WHITE = (229, 231, 235, 255)


def draw(size: int) -> Image.Image:
    scale = size / BASE
    image = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    radius = int(220 * scale)
    draw.rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=NAVY)
    band = Image.new("L", (1, size), 0)
    for y in range(size):
        band.putpixel((0, y), int(150 * (1 - y / size) ** 1.6))
    light = Image.new("RGBA", (size, size), NAVY_LIGHT)
    image = Image.composite(light, image, band.resize((size, size)))
    draw = ImageDraw.Draw(image)
    inset = int(192 * scale)
    stroke = max(1, int(84 * scale))
    draw.ellipse((inset, inset, size - inset, size - inset), outline=GREEN, width=stroke)
    middle = size // 2
    hand = int(232 * scale)
    hand_width = max(1, int(78 * scale))
    draw.rounded_rectangle(
        (middle - hand_width // 2, middle - hand, middle + hand_width // 2, middle),
        radius=hand_width // 2, fill=WHITE,
    )
    draw.rounded_rectangle(
        (middle, middle - hand_width // 2, middle + hand, middle + hand_width // 2),
        radius=hand_width // 2, fill=WHITE,
    )
    return image


def main() -> None:
    big = draw(BASE)
    sizes = [256, 128, 64, 48, 32, 16]
    frames = {size: big.resize((size, size), Image.LANCZOS) for size in sizes}
    frames[256].save(ICO, format="ICO", sizes=[(size, size) for size in sizes])
    frames[64].save(PNG, format="PNG")
    print("wrote", ICO, "and", PNG)


if __name__ == "__main__":
    main()
