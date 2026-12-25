"""Draws the plugin's toolbar icon (assets/obsidian.png): a page with two sync arrows.

    python3 tools/make-icon.py

Needs Pillow. Black on transparent, 48 x 48 like the icon of the plugin template.
"""

import math
import os

from PIL import Image, ImageDraw

SIZE = 48
S = 8  # drawn larger, then scaled down for smooth edges
BLACK = (0, 0, 0, 255)


def arc_points(cx, cy, r, start, end, steps=40):
    return [
        (cx + r * math.cos(math.radians(start + (end - start) * i / steps)),
         cy + r * math.sin(math.radians(start + (end - start) * i / steps)))
        for i in range(steps + 1)
    ]


def arrow_head(draw, tip_angle, cx, cy, r, size, clockwise):
    """A triangle at the end of an arc, pointing along it."""
    a = math.radians(tip_angle)
    x, y = cx + r * math.cos(a), cy + r * math.sin(a)
    # Direction of travel along the circle.
    dx, dy = (-math.sin(a), math.cos(a)) if clockwise else (math.sin(a), -math.cos(a))
    nx, ny = -dy, dx
    tip = (x + dx * size * 0.9, y + dy * size * 0.9)
    left = (x + nx * size * 0.75, y + ny * size * 0.75)
    right = (x - nx * size * 0.75, y - ny * size * 0.75)
    draw.polygon([tip, left, right], fill=BLACK)


def main():
    n = SIZE * S
    image = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    w = 3.4 * S  # line width

    # The page, with a folded corner.
    left, top, right, bottom, fold = 9 * S, 4 * S, 39 * S, 44 * S, 10 * S
    outline = [(left, top), (right - fold, top), (right, top + fold), (right, bottom), (left, bottom), (left, top)]
    draw.line(outline, fill=BLACK, width=int(w), joint='curve')
    draw.line([(right - fold, top), (right - fold, top + fold), (right, top + fold)], fill=BLACK, width=int(w * 0.8), joint='curve')
    for x, y in outline[:-1]:
        draw.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill=BLACK)

    # Two arrows chasing each other.
    cx, cy, r = 24 * S, 28.5 * S, 7.6 * S
    for start in (200, 20):
        draw.line(arc_points(cx, cy, r, start, start + 118), fill=BLACK, width=int(w * 0.9), joint='curve')
        arrow_head(draw, start + 118, cx, cy, r, 4.4 * S, True)

    icon = image.resize((SIZE, SIZE), Image.LANCZOS)
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets', 'icon.png')
    icon.save(out, optimize=True)
    print('Wrote ' + os.path.normpath(out))


if __name__ == '__main__':
    main()
