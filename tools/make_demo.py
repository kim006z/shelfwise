#!/usr/bin/env python3
"""Build the demo video from real screenshots of the deployed app.

Every product frame is a screenshot of https://kim006z.github.io/shelfwise/
running in a browser (files in `screenshots/`), moved with a slow push-in so
the video reads as a film rather than a slideshow. Title, editorial and end
cards are drawn here.

    python3 tools/make_demo.py

Requires: Pillow, ffmpeg.
"""
from __future__ import annotations

import pathlib
import shutil
import subprocess
from dataclasses import dataclass
from typing import Optional, Tuple

from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHOTS = ROOT / "screenshots"
FRAMES = ROOT / "docs" / "frames"
VIDEO = ROOT / "docs" / "demo.mp4"

W, H = 1280, 720
SHOT_H = 636
CAPTION_H = 84
FPS = 24

PAPER = (246, 243, 236)
INK = (25, 24, 20)
INK_2 = (74, 70, 61)
INK_3 = (125, 119, 106)
GREEN = (31, 107, 74)
AMBER = (168, 100, 26)
CAPTION_BG = (250, 248, 242)

SERIF = "/usr/share/fonts/truetype/freefont/FreeSerif.ttf"
SERIF_BOLD = "/usr/share/fonts/truetype/freefont/FreeSerifBold.ttf"
SANS = "/usr/share/fonts/truetype/freefont/FreeSans.ttf"
MONO = "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf"
MONO_BOLD = "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf"


def font(path: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path, size)


def wrap(draw: ImageDraw.ImageDraw, text: str, fnt, width: int) -> list[str]:
    words, lines, line = text.split(), [], ""
    for word in words:
        trial = (line + " " + word).strip()
        if draw.textlength(trial, font=fnt) <= width:
            line = trial
        else:
            if line:
                lines.append(line)
            line = word
    if line:
        lines.append(line)
    return lines


@dataclass
class Scene:
    kind: str                       # "title" | "shot" | "editorial" | "end"
    seconds: float
    caption: str = ""
    kicker: str = ""
    image: Optional[str] = None
    crop: Optional[Tuple[float, float, float, float]] = None   # fractional box of the source
    zoom: Tuple[float, float] = (1.0, 1.045)
    lines: Tuple[str, ...] = ()
    headline: str = ""
    sub: str = ""


SCENES = [
    Scene(kind="title", seconds=5.0,
          kicker="ARBITER HACKS V1 · THEME TRACK: RETHINKING WASTE",
          headline="Shelfwise",
          sub="Order what sells. Rescue what doesn’t."),

    Scene(kind="editorial", seconds=9.0, kicker="THE PROBLEM",
          lines=(
              "A small shop bets every morning on something that dies tomorrow.",
              "It orders by habit, adds a buffer to keep the shelf full,",
              "and pays for that buffer in the bin.",
          ),
          headline="The food is fine. The date is not.",
          sub="Retail is where perfectly edible food becomes waste on a schedule."),

    Scene(kind="shot", seconds=17.0, image="01-todays-order.png",
          crop=(0.0, 0.195, 0.78, 0.995),
          caption="Tomorrow’s order, per product, with the reason written next to the number."),

    Scene(kind="shot", seconds=14.0, image="05-forecast-detail.png",
          crop=(0.68, 0.0, 1.0, 0.95), zoom=(1.0, 1.03),
          caption="Open any line: the model, its held-out error, the weekday profile it learned, the arithmetic."),

    Scene(kind="shot", seconds=14.0, image="02-promotion.png",
          crop=(0.0, 0.195, 0.78, 0.995),
          caption="Tick “promotion tomorrow”: the forecast lifts, the order follows. ₩360,480 → ₩567,900."),

    Scene(kind="shot", seconds=18.0, image="03-rescue-queue.png",
          crop=(0.0, 0.10, 0.78, 0.90), zoom=(1.0, 1.03),
          caption="What will not sell gets a markdown ladder, the food bank, and only then the bin."),

    Scene(kind="shot", seconds=22.0, image="04-replay.png",
          crop=(0.0, 0.095, 0.78, 0.995), zoom=(1.0, 1.06),
          caption="Sixteen weeks replayed twice on identical demand — the baseline tuned to the same availability."),

    Scene(kind="editorial", seconds=12.0, kicker="THE RESULT · 3 SHOPS · 60 PRODUCTS · 113 DAYS",
          lines=(
              "41.3% less food binned at the same availability.",
              "85.7 kg marked down, 27.5 kg donated — 68 meals.",
              "₩884,673 of price kept on food that would have been thrown out.",
          ),
          headline="645.3 kg → 378.5 kg",
          sub="Availability 96.6% vs 96.3%. The trade-off is exposed, not hidden."),

    Scene(kind="shot", seconds=12.0, image="06-method.png",
          crop=(0.0, 0.055, 0.78, 0.96),
          caption="A Poisson regression with weather and promotions, Holt-Winters and Croston where they fit — 102 tests, CI."),

    Scene(kind="end", seconds=7.0, kicker="SHELFWISE",
          headline="Order what sells. Rescue what doesn’t.",
          sub="kim006z.github.io/shelfwise  ·  github.com/kim006z/shelfwise\nBuilt by Junghyun Kim for Arbiter Hacks V1"),
]


def fit_shot(img: Image.Image, scene: Scene, t: float) -> Image.Image:
    """Crop the region of the screenshot the scene cares about, then push in."""
    src = img.convert("RGB")
    fw, fh = src.size
    x0, y0, x1, y1 = scene.crop if scene.crop else (0.0, 0.0, 1.0, 1.0)
    box = (int(x0 * fw), int(y0 * fh), int(x1 * fw), int(y1 * fh))
    region = src.crop(box)

    # Push in: shrink the crop window slightly over the scene.
    zoom = scene.zoom[0] + (scene.zoom[1] - scene.zoom[0]) * t
    rw, rh = region.size
    cw, ch = int(rw / zoom), int(rh / zoom)
    left = (rw - cw) // 2
    top = int((rh - ch) * 0.35)
    region = region.crop((left, top, left + cw, top + ch))

    # Fit into the shot area, preserving aspect, on the paper ground.
    target = Image.new("RGB", (W, SHOT_H), PAPER)
    ratio = min(W / region.width, SHOT_H / region.height)
    new = region.resize((max(1, int(region.width * ratio)), max(1, int(region.height * ratio))), Image.LANCZOS)
    target.paste(new, ((W - new.width) // 2, (SHOT_H - new.height) // 2))
    return target


def caption_bar(text: str) -> Image.Image:
    bar = Image.new("RGB", (W, CAPTION_H), CAPTION_BG)
    d = ImageDraw.Draw(bar)
    d.line([(0, 0), (W, 0)], fill=(221, 214, 199), width=1)
    fnt = font(SERIF, 21)
    lines = wrap(d, text, fnt, W - 120)
    y = 18 if len(lines) == 1 else 10
    for line in lines[:2]:
        d.text((60, y), line, font=fnt, fill=INK_2)
        y += 27
    d.rectangle([40, 18, 44, 18 + 44], fill=GREEN)
    return bar


def draw_title(scene: Scene, t: float) -> Image.Image:
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img)
    # A quiet shelf: three horizontal rules that draw themselves in.
    for i, y in enumerate((196, 236, 276)):
        w = int((W * 0.26) * min(1.0, max(0.0, (t - 0.05 * i) * 3)))
        d.rectangle([80, y, 80 + w, y + 2], fill=(215, 206, 188))
    d.text((80, 92), scene.kicker, font=font(MONO, 15), fill=AMBER)
    d.text((78, 300), scene.headline, font=font(SERIF_BOLD, 92), fill=INK)
    d.text((80, 418), scene.sub, font=font(SERIF, 30), fill=INK_2)
    small = font(MONO, 15)
    d.text((80, H - 92), "Junghyun Kim  ·  github.com/kim006z/shelfwise", font=small, fill=INK_3)
    return img


def draw_editorial(scene: Scene, t: float) -> Image.Image:
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img)
    d.text((80, 96), scene.kicker, font=font(MONO, 15), fill=AMBER)
    d.text((78, 140), scene.headline, font=font(SERIF_BOLD, 52), fill=INK)

    y = 236
    fnt = font(SERIF, 27)
    for i, line in enumerate(scene.lines):
        revealed = t > 0.10 + i * 0.10
        if revealed:
            d.text((80, y), line, font=fnt, fill=INK_2 if i < len(scene.lines) - 1 else INK)
        y += 44

    if scene.sub:
        d.rectangle([80, 400, 84, 470], fill=GREEN)
        sub_lines = wrap(d, scene.sub, font(SERIF, 22), W - 240)
        sy = 408
        for line in sub_lines:
            d.text((100, sy), line, font=font(SERIF, 22), fill=INK_3)
            sy += 30
    return img


def draw_end(scene: Scene, t: float) -> Image.Image:
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img)
    d.text((80, 150), scene.kicker, font=font(MONO, 16), fill=AMBER)
    d.text((78, 196), scene.headline, font=font(SERIF_BOLD, 56), fill=INK)
    y = 300
    for line in scene.sub.split("\n"):
        d.text((80, y), line, font=font(MONO, 17), fill=INK_2)
        y += 34
    d.rectangle([80, 420, 84, 470], fill=GREEN)
    d.text((100, 428), "No API keys, no server, no language model: every number reproducible.",
           font=font(SERIF, 21), fill=INK_3)
    return img


def main() -> int:
    if FRAMES.exists():
        shutil.rmtree(FRAMES)
    FRAMES.mkdir(parents=True)
    shot_cache = {}

    index = 0
    total = 0.0
    for scene in SCENES:
        frames = int(scene.seconds * FPS)
        total += scene.seconds
        src = None
        if scene.image:
            if scene.image not in shot_cache:
                shot_cache[scene.image] = Image.open(SHOTS / scene.image)
            src = shot_cache[scene.image]
        for i in range(frames):
            t = i / max(1, frames - 1)
            if scene.kind == "title":
                frame = draw_title(scene, t)
            elif scene.kind == "editorial":
                frame = draw_editorial(scene, t)
            elif scene.kind == "end":
                frame = draw_end(scene, t)
            else:
                frame = Image.new("RGB", (W, H), PAPER)
                frame.paste(fit_shot(src, scene, t), (0, 0))
                if scene.caption:
                    frame.paste(caption_bar(scene.caption), (0, SHOT_H))
            # Global fade at the very start and end.
            frame.save(FRAMES / f"frame_{index:05d}.jpg", quality=93, subsampling=0)
            index += 1

    print(f"{index} frames, {total:.1f} s")

    cmd = [
        "ffmpeg", "-y", "-framerate", str(FPS), "-i", str(FRAMES / "frame_%05d.jpg"),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "19", "-preset", "medium",
        "-movflags", "+faststart", str(VIDEO),
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print(f"wrote {VIDEO} ({VIDEO.stat().st_size / 1024 / 1024:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
