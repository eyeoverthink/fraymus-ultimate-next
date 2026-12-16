"""Draws the web app's icons (step 16): the shell's diamond on its background colour.

    python3 scripts/make-icons.py

Writes packages/web/public/icons/: icon-192.png, icon-512.png, maskable-512.png (the diamond inside
the safe zone Android crops to), apple-touch-icon.png (180, no transparency, as iOS wants) and
icon.svg. Also the desktop app's icons in desktop/src-tauri/icons/ (PNG, ICO for Windows, ICNS for
macOS). The files are committed; run this again only to change the design.
"""
from pathlib import Path

from PIL import Image, ImageDraw

BG = (11, 13, 18)        # --bg
ACCENT = (124, 92, 255)  # --accent
CYAN = (34, 211, 238)    # --accent-2
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "packages/web/public/icons"
DESKTOP = ROOT / "desktop/src-tauri/icons"


def draw(size: int, scale: float, rounded: bool) -> Image.Image:
    big = size * 4  # draw large, then shrink, for smooth edges
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle([0, 0, big - 1, big - 1], radius=int(big * 0.22), fill=BG)
    else:
        d.rectangle([0, 0, big, big], fill=BG)
    c = big / 2
    r = big * scale / 2
    d.polygon([(c, c - r), (c + r, c), (c, c + r), (c - r, c)], fill=ACCENT)
    inner = r * 0.42
    d.polygon([(c, c - inner), (c + inner, c), (c, c + inner), (c - inner, c)], fill=CYAN)
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    draw(192, 0.62, True).save(OUT / "icon-192.png", optimize=True)
    draw(512, 0.62, True).save(OUT / "icon-512.png", optimize=True)
    # Maskable: full-bleed background, the mark within the central 80% circle.
    draw(512, 0.46, False).save(OUT / "maskable-512.png", optimize=True)
    draw(180, 0.56, False).convert("RGB").save(OUT / "apple-touch-icon.png", optimize=True)
    (OUT / "icon.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
        '<rect width="100" height="100" rx="22" fill="#0b0d12"/>'
        '<path d="M50 19 81 50 50 81 19 50Z" fill="#7c5cff"/>'
        '<path d="M50 37 63 50 50 63 37 50Z" fill="#22d3ee"/></svg>\n'
    )
    DESKTOP.mkdir(parents=True, exist_ok=True)
    for size, name in [(32, "32x32.png"), (128, "128x128.png"), (256, "128x128@2x.png"), (512, "icon.png")]:
        draw(size, 0.62, True).save(DESKTOP / name, optimize=True)
    big = draw(1024, 0.62, True)
    big.save(DESKTOP / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    big.save(DESKTOP / "icon.icns")
    print(f"icons written to {OUT} and {DESKTOP}")


if __name__ == "__main__":
    main()
