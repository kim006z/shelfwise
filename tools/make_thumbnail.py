#!/usr/bin/env python3
"""Draw the Devpost thumbnail (1350x900, 3:2).

The picture in it is a crop of the running app's own replay screen, so the
thumbnail shows the product rather than an illustration of it.

    python3 tools/make_thumbnail.py
"""
from __future__ import annotations

import pathlib

from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHOTS = ROOT / "screenshots"
OUT = SHOTS / "thumbnail.png"

W, H = 1350, 900
PAPER = (246, 243, 236)
INK = (25, 24, 20)
INK_2 = (74, 70, 61)
INK_3 = (125, 119, 106)
GREEN = (31, 107, 74)
AMBER = (168, 100, 26)

SERIF = "/usr/share/fonts/truetype/freefont/FreeSerif.ttf"
SERIF_BOLD = "/usr/share/fonts/truetype/freefont/FreeSerifBold.ttf"
MONO = "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf"


def font(path: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path, size)


def main() -> int:
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img)

    # Top block: the name and the claim.
    d.text((72, 64), "ARBITER HACKS V1  ·  RETHINKING WASTE", font=font(MONO, 15), fill=AMBER)
    d.text((68, 96), "Shelfwise", font=font(SERIF_BOLD, 78), fill=INK)
    d.text((72, 196), "Order what sells. Rescue what doesn’t.", font=font(SERIF, 30), fill=INK_2)

    d.rectangle([72, 262, 76, 330], fill=GREEN)
    d.text((92, 264), "41.3% less food binned", font=font(SERIF_BOLD, 34), fill=GREEN)
    d.text((92, 308), "at the same availability — 3 shops, 60 products, 16 weeks", font=font(SERIF, 20), fill=INK_3)

    # The replay screen, cropped to the parts that carry the claim.
    shot = Image.open(SHOTS / "04-replay.png").convert("RGB")
    fw, fh = shot.size
    region = shot.crop((int(0.175 * fw), int(0.455 * fh), int(0.82 * fw), int(0.885 * fh)))

    # Crop-to-fill the card box, so nothing is letterboxed or cut by the edge.
    box_w, box_h = W - 144, 442
    ratio = max(box_w / region.width, box_h / region.height)
    scaled = region.resize((int(region.width * ratio + 0.5), int(region.height * ratio + 0.5)), Image.LANCZOS)
    left = max(0, (scaled.width - box_w) // 2)
    top_crop = max(0, (scaled.height - box_h) // 3)
    region = scaled.crop((left, top_crop, left + box_w, top_crop + box_h))

    top = 372
    d.rounded_rectangle([68, top - 10, W - 68, top + box_h + 10], radius=10, fill=(255, 253, 248),
                        outline=(221, 214, 199), width=1)
    img.paste(region, (72, top))

    d.text((72, H - 52), "kim006z.github.io/shelfwise", font=font(MONO, 15), fill=INK_3)
    d.text((W - 72, H - 52), "Junghyun Kim", font=font(MONO, 15), fill=INK_3, anchor="ra")

    img.save(OUT)
    print(f"wrote {OUT} ({img.size[0]}x{img.size[1]})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
