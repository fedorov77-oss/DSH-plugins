#!/usr/bin/env python3
"""Local fallback for image_standardize: replace flat portrait background,
keep the full frame, and write a square JPEG with a soft blurred backdrop."""
import json
import statistics
import sys
from collections import deque
from pathlib import Path

from PIL import Image, ImageEnhance, ImageFilter, ImageOps


def dist(a, b):
    return abs(a[0] - b[0]) + abs(a[1] - b[1]) + abs(a[2] - b[2])


def hex_rgb(value):
    value = value.strip().lstrip("#")
    if len(value) != 6:
        raise ValueError("background must be #RRGGBB")
    return tuple(int(value[i:i + 2], 16) for i in (0, 2, 4))


def remove_background(im, target, tolerance=32):
    im = im.convert("RGB")
    px = im.load()
    w, h = im.size
    border = []
    for x in range(w):
        border.extend([px[x, 0], px[x, 2]])
    for y in range(0, h // 2):
        border.extend([px[0, y], px[w - 1, y]])
    bg = tuple(int(statistics.median([c[i] for c in border])) for i in range(3))
    mask = [[False] * w for _ in range(h)]
    q = deque()
    for x in range(w):
        for y in (0, 1, 2, h - 3, h - 2, h - 1):
            if dist(px[x, y], bg) <= tolerance:
                mask[y][x] = True
                q.append((x, y))
    for y in range(h):
        for x in (0, 1, 2, w - 3, w - 2, w - 1):
            if dist(px[x, y], bg) <= tolerance:
                mask[y][x] = True
                q.append((x, y))
    while q:
        x, y = q.popleft()
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < w and 0 <= ny < h and not mask[ny][nx] and dist(px[nx, ny], bg) <= tolerance:
                mask[ny][nx] = True
                q.append((nx, ny))
    m = Image.new("L", (w, h), 0)
    mp = m.load()
    for y in range(h):
        for x in range(w):
            if mask[y][x]:
                mp[x, y] = 255
    m = m.filter(ImageFilter.GaussianBlur(1.2))
    return Image.composite(Image.new("RGB", (w, h), target), im, m)


def process(path, output_dir, background, size):
    Path(output_dir).mkdir(parents=True, exist_ok=True)
    im = Image.open(path).convert("RGB")
    target = hex_rgb(background)
    clean = remove_background(im, target)
    fg = ImageOps.contain(clean, (size, size), method=Image.Resampling.LANCZOS)
    bg = ImageOps.fit(im, (size, size), method=Image.Resampling.LANCZOS, centering=(0.5, 0.4))
    bg = bg.filter(ImageFilter.GaussianBlur(28))
    bg = ImageEnhance.Brightness(bg).enhance(0.72)
    bg = ImageEnhance.Color(bg).enhance(0.75)
    bg = Image.blend(bg, Image.new("RGB", (size, size), target), 0.10)
    bg.paste(fg, ((size - fg.width) // 2, (size - fg.height) // 2))
    out = Path(output_dir) / f"standardized-{Path(path).stem}.jpg"
    bg.save(out, quality=93, optimize=True)
    return str(out)


def main():
    payload = json.loads(sys.argv[1])
    outputs = []
    for f in payload["files"]:
        outputs.append(process(f, payload["outputDir"], payload["background"], payload["size"]))
    json.dump({"provider": "local", "outputs": outputs}, sys.stdout, ensure_ascii=True)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
