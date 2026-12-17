#!/usr/bin/env python3
"""Draws resources/atlases/unit-atlas.png and the airfield's icon.

Every unit is vector art in a 13 x 13 tile cell, pointing up; the renderer
turns it to its heading and colors it. The channels are not colors:

    R  shade: 0 black, 0.5 the plain color, 1 white
    G  how much of the owner's territory color shows
    B  how much of the owner's border color shows (what neither covers is
       bare metal)
    A  coverage

and R, G and B are stored premultiplied by A, so linear filtering and mipmaps
don't darken the edges. unit.frag.glsl divides them back out.

The column order must match UNIT_ORDER in UnitPass.ts.

    pip install cairocffi cairosvg pillow numpy
    python3 scripts/sprites/generate_unit_atlas.py
"""

import io
import math
from pathlib import Path

import cairocffi as cairo
import cairosvg
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
CELL = 128
TILES = 13

# (shade, territory, border)
TERR = lambda s=0.5: (s, 1, 0)
BORD = lambda s=0.5: (s, 0, 1)
METAL = lambda s=0.5: (s, 0, 0)


class Pen:
    def __init__(self):
        self.surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, CELL, CELL)
        c = self.c = cairo.Context(self.surface)
        c.translate(CELL / 2, CELL / 2)
        c.scale(CELL / TILES, CELL / TILES)
        c.set_line_join(cairo.LINE_JOIN_ROUND)
        c.set_line_cap(cairo.LINE_CAP_ROUND)

    def paint(self, color, alpha=1.0, stroke=None):
        self.c.set_source_rgba(*color, alpha)
        if stroke is None:
            self.c.fill()
        else:
            self.c.set_line_width(stroke)
            self.c.stroke()

    def poly(self, points, color, alpha=1.0, mirror=False):
        """A polygon; with mirror, points are the right side from the top."""
        if mirror:
            points = points + [(-x, y) for x, y in reversed(points)]
        self.c.new_path()
        for p in points:
            self.c.line_to(*p)
        self.c.close_path()
        self.paint(color, alpha)

    def curve(self, start, segments, color, alpha=1.0):
        """A closed shape of cubic curves, mirrored left to right."""
        c = self.c
        c.new_path()
        c.move_to(*start)
        pts = [start]
        for a, b, p in segments:
            c.curve_to(*a, *b, *p)
            pts.append(p)
        c.line_to(-pts[-1][0], pts[-1][1])
        for (a, b, _), p in zip(reversed(segments), reversed(pts[:-1])):
            c.curve_to(-b[0], b[1], -a[0], a[1], -p[0], p[1])
        c.close_path()
        self.paint(color, alpha)

    def box(self, cx, cy, w, h, color, r=0.0, alpha=1.0):
        c = self.c
        x, y = cx - w / 2, cy - h / 2
        c.new_path()
        if r <= 0:
            c.rectangle(x, y, w, h)
        else:
            r = min(r, w / 2, h / 2)
            c.arc(x + w - r, y + r, r, -math.pi / 2, 0)
            c.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
            c.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
            c.arc(x + r, y + r, r, math.pi, 1.5 * math.pi)
            c.close_path()
        self.paint(color, alpha)

    def disc(self, cx, cy, r, color, alpha=1.0):
        self.c.new_path()
        self.c.arc(cx, cy, r, 0, 2 * math.pi)
        self.paint(color, alpha)

    def line(self, points, color, width, alpha=1.0):
        self.c.new_path()
        for p in points:
            self.c.line_to(*p)
        self.paint(color, alpha, stroke=width)

    def glow(self, cx, cy, r, color, alpha):
        g = cairo.RadialGradient(cx, cy, 0, cx, cy, r)
        g.add_color_stop_rgba(0, *color, alpha)
        g.add_color_stop_rgba(1, *color, 0)
        self.c.new_path()
        self.c.arc(cx, cy, r, 0, 2 * math.pi)
        self.c.set_source(g)
        self.c.fill()

    def pixels(self):
        self.surface.flush()
        a = np.frombuffer(self.surface.get_data(), np.uint8)
        a = a.reshape(CELL, self.surface.get_stride(), order="C")[:, : CELL * 4]
        return a.reshape(CELL, CELL, 4)[:, :, [2, 1, 0, 3]].copy()


# --------------------------------------------------------------------------
# Ships
# --------------------------------------------------------------------------


def hull(p, w, bow, stern, color, inset=0.0):
    w2 = w / 2 - inset
    top, bottom = bow + inset * 1.6, stern - inset
    p.curve(
        (0, top),
        [
            ((w2 * 0.75, top + (bottom - top) * 0.16), (w2, top + (bottom - top) * 0.3), (w2, top + (bottom - top) * 0.5)),
            ((w2, top + (bottom - top) * 0.8), (w2 * 0.92, bottom - 0.1), (w2 * 0.72, bottom)),
        ],
        color,
    )


def transport(p):
    hull(p, 3.7, -3.5, 3.3, BORD(0.28))
    hull(p, 3.7, -3.5, 3.3, TERR(0.5), 0.42)
    # Troops on the benches
    for y in (-0.9, 0.1, 1.1):
        p.box(0, y, 2.1, 0.5, BORD(0.4), 0.2)
        for x in (-0.65, 0, 0.65):
            p.disc(x, y, 0.23, TERR(0.82))
    p.box(0, 2.45, 1.5, 0.7, METAL(0.35), 0.15)


def trade_ship(p):
    hull(p, 3.6, -4.6, 4.4, BORD(0.3))
    hull(p, 3.6, -4.6, 4.4, METAL(0.36), 0.36)
    for row, y in enumerate((-2.6, -1.55, -0.5, 0.55, 1.6)):
        n = 2 if row == 0 else 3
        for i in range(n):
            x = (i - (n - 1) / 2) * 0.86
            shade = (0.62, 0.45, 0.54)[(i + row) % 3]
            color = TERR(shade) if (i + 2 * row) % 4 else METAL(0.62)
            p.box(x, y, 0.78, 0.94, color, 0.08)
    p.box(0, 3.1, 2.4, 1.1, METAL(0.72), 0.15)
    p.box(0, 2.85, 1.9, 0.3, METAL(0.2), 0.1)


def warship(p):
    hull(p, 4.3, -6.1, 5.9, BORD(0.25))
    hull(p, 4.3, -6.1, 5.9, TERR(0.52), 0.4)
    p.poly([(0, -4.9), (0.95, -2.9), (0.9, -2.5)], TERR(0.66), mirror=True)
    # Superstructure, darkest at the edge so it stands up off the deck
    p.box(0, 0.35, 2.5, 4.0, BORD(0.34), 0.5)
    p.box(0, 0.3, 2.0, 3.4, METAL(0.56), 0.4)
    p.box(0, -0.85, 1.8, 0.45, METAL(0.16), 0.2)
    p.box(0, 0.35, 1.1, 1.1, METAL(0.72), 0.2)
    p.disc(0, 1.45, 0.42, METAL(0.22))
    # Gun turrets, two forward and one aft
    for y, d in ((-3.35, -1), (-2.0, -1), (3.6, 1)):
        for x in (-0.28, 0.28):
            p.line([(x, y), (x, y + d * 1.35)], METAL(0.2), 0.2)
        p.box(0, y, 1.25, 1.0, BORD(0.3), 0.35)
        p.box(0, y, 0.85, 0.62, METAL(0.62), 0.25)


# --------------------------------------------------------------------------
# Missiles and bombs: bodies in the hot flicker colors (territory and border
# take them), so they stay as visible as the old sprites
# --------------------------------------------------------------------------


def flame(p, y, w, length):
    p.glow(0, y + length * 0.35, length * 0.9, BORD(0.7), 0.55)
    p.curve((0, y - 0.1), [((w, y), (w * 0.8, y + length * 0.5), (0.0, y + length))], BORD(0.62), 0.95)
    p.curve((0, y - 0.1), [((w * 0.5, y), (w * 0.4, y + length * 0.35), (0.0, y + length * 0.6))], METAL(0.98))


def missile(p, w, nose, tail, fins, flame_length, body=TERR(0.5)):
    flame(p, tail, w * 0.42, flame_length)
    w2 = w / 2
    p.poly([(w2 * 0.6, tail - fins * 1.5), (w2 + fins, tail + 0.1), (w2 * 0.6, tail)], METAL(0.22), mirror=False)
    p.poly([(-w2 * 0.6, tail - fins * 1.5), (-w2 - fins, tail + 0.1), (-w2 * 0.6, tail)], METAL(0.22), mirror=False)
    shoulder = nose + w * 1.15
    shape = [
        ((w2 * 0.7, nose + w * 0.3), (w2, shoulder - w * 0.3), (w2, shoulder)),
        ((w2, shoulder + 0.5), (w2, tail - 0.5), (w2 * 0.8, tail)),
    ]
    p.curve((0, nose), shape, METAL(0.15))
    inner = [tuple((x * 0.74, y if y < tail else tail - 0.12) for x, y in seg) for seg in shape]
    p.curve((0, nose + 0.28), inner, body)
    p.line([(-w2 * 0.3, shoulder), (-w2 * 0.3, tail - 0.5)], METAL(0.95), w * 0.12, 0.8)
    p.box(0, shoulder + 0.15, w * 0.78, 0.26, METAL(0.18))


def atom_bomb(p):
    missile(p, 2.1, -3.6, 2.0, 0.75, 2.0)


def hydrogen_bomb(p):
    missile(p, 2.9, -4.5, 2.5, 1.0, 2.4)
    p.box(0, 0.4, 2.2, 0.3, METAL(0.18))


def mirv(p):
    missile(p, 3.3, -5.9, 3.2, 1.2, 2.9)
    for x in (-0.95, 0, 0.95):
        y = -5.0 if x == 0 else -3.9
        p.poly([(x, y), (x + 0.42, y + 1.5), (x - 0.42, y + 1.5)], METAL(0.92))
    for y in (0.0, 1.2):
        p.box(0, y, 2.5, 0.28, METAL(0.18))


def sam_missile(p):
    missile(p, 1.05, -2.2, 1.0, 0.5, 1.9, METAL(0.85))


def shell(p):
    p.glow(0, 0, 1.5, TERR(0.6), 0.75)
    p.box(0, 0, 0.62, 1.5, METAL(1.0), 0.3)


def mirv_warhead(p):
    p.glow(0, 0.6, 2.2, TERR(0.6), 0.7)
    p.poly([(0, -1.9), (0.85, 0.9), (0.5, 1.3)], METAL(0.16), mirror=True)
    p.poly([(0, -1.35), (0.52, 0.8), (0.3, 1.0)], TERR(0.62), mirror=True)


# --------------------------------------------------------------------------
# Trains
# --------------------------------------------------------------------------


def train_engine(p):
    p.box(0, 0, 3.1, 4.9, BORD(0.22), 0.9)
    p.box(0, 0.1, 2.4, 4.2, BORD(0.5), 0.7)
    p.box(0, -1.55, 1.9, 0.6, METAL(0.15), 0.25)
    p.box(0, 0.6, 1.1, 2.3, BORD(0.7), 0.3)
    for y in (0.0, 0.7, 1.4):
        p.box(0, y, 0.8, 0.22, METAL(0.2), 0.1)
    for x in (-0.8, 0.8):
        p.disc(x, -2.2, 0.24, METAL(1.0))


def carriage(p, loaded):
    p.box(0, 0, 3.0, 4.6, BORD(0.24), 0.45)
    p.box(0, 0, 2.3, 3.9, TERR(0.3) if loaded else TERR(0.5), 0.3)
    if loaded:
        for y in (-1.15, 0.05, 1.25):
            for x in (-0.55, 0.55):
                p.box(x, y, 0.95, 1.0, METAL(0.66), 0.12)
                p.line([(x - 0.3, y), (x + 0.3, y)], METAL(0.3), 0.14)
    else:
        for y in (-1.2, 0, 1.2):
            p.box(0, y, 2.3, 0.16, BORD(0.3))


# --------------------------------------------------------------------------
# Tanks
# --------------------------------------------------------------------------


def tank(p):
    for side in (-1, 1):
        x = side * 2.0
        p.box(x, 0, 1.45, 7.0, METAL(0.1), 0.5)
        for i in range(11):
            p.box(x, -3.05 + i * 0.61, 1.2, 0.3, METAL(0.3), 0.08)
        p.box(x - side * 0.28, 0, 0.9, 6.3, BORD(0.3), 0.3)
    p.poly([(0, -3.2), (1.35, -3.0), (1.6, -2.3), (1.6, 2.7), (1.3, 3.1)], BORD(0.24), mirror=True)
    p.poly([(0, -2.8), (1.05, -2.65), (1.25, -2.1), (1.25, 2.45), (1.0, 2.75)], TERR(0.46), mirror=True)
    p.poly([(0, -2.75), (1.0, -2.6), (1.15, -1.9)], TERR(0.66), mirror=True)
    for y in (1.75, 2.1, 2.45):
        p.box(0, y, 1.7, 0.16, METAL(0.15))


def tank_turret(p):
    """Turns on its own, about the middle of the cell."""
    p.box(0, -2.9, 0.62, 4.0, METAL(0.14), 0.15)
    p.box(0, -2.9, 0.3, 3.8, METAL(0.5), 0.1)
    p.box(0, -4.75, 0.86, 0.75, METAL(0.16), 0.15)
    p.poly([(0, -1.65), (0.95, -1.4), (1.5, -0.4), (1.4, 1.1), (0.9, 1.65)], METAL(0.12), mirror=True)
    p.poly([(0, -1.35), (0.8, -1.15), (1.2, -0.3), (1.12, 0.95), (0.75, 1.35)], TERR(0.6), mirror=True)
    p.disc(0.4, 0.3, 0.46, BORD(0.3))
    p.disc(0.4, 0.3, 0.28, TERR(0.82))


# --------------------------------------------------------------------------
# Planes
# --------------------------------------------------------------------------


def fighter(p):
    # Wings and tail
    p.poly([(0.5, -1.4), (4.2, 2.2), (4.2, 3.0), (0.6, 2.6)], BORD(0.24))
    p.poly([(-0.5, -1.4), (-4.2, 2.2), (-4.2, 3.0), (-0.6, 2.6)], BORD(0.24))
    for s in (-1, 1):
        p.poly([(s * 0.6, -0.8), (s * 3.75, 2.2), (s * 3.75, 2.6), (s * 0.6, 2.25)], TERR(0.52))
        p.poly([(s * 0.6, -0.8), (s * 3.75, 2.2), (s * 3.3, 2.2), (s * 0.6, 0.1)], TERR(0.7))
        p.poly([(s * 0.4, 2.9), (s * 2.1, 4.4), (s * 2.1, 5.0), (s * 0.4, 4.6)], BORD(0.24))
        p.poly([(s * 0.5, 3.3), (s * 1.75, 4.4), (s * 1.75, 4.65), (s * 0.5, 4.3)], TERR(0.55))
        p.box(s * 4.2, 2.3, 0.26, 2.3, METAL(0.8), 0.1)
    # Engines
    for x in (-0.42, 0.42):
        p.glow(x, 5.2, 0.9, METAL(1.0), 0.5)
        p.box(x, 4.6, 0.62, 0.9, METAL(0.2), 0.15)
    # Body
    body = [((0.7, -4.7), (0.92, -3.0), (0.95, -1.2)), ((1.0, 1.0), (1.0, 3.2), (0.78, 4.6))]
    p.curve((0, -5.9), body, BORD(0.24))
    inner = [((0.4, -4.6), (0.6, -3.0), (0.62, -1.2)), ((0.66, 1.0), (0.66, 3.2), (0.5, 4.4))]
    p.curve((0, -5.2), inner, TERR(0.62))
    p.curve((0, -3.7), [((0.42, -3.4), (0.46, -2.0), (0.0, -1.2))], METAL(0.12))
    p.curve((0, -3.4), [((0.2, -3.2), (0.2, -2.7), (0.0, -2.4))], METAL(0.9), 0.9)


def bomber(p):
    # Tail plane
    p.poly([(0, 3.6), (2.4, 4.5), (2.4, 5.1), (0, 5.0)], BORD(0.22), mirror=True)
    p.poly([(0, 4.0), (2.05, 4.65), (2.05, 4.85), (0, 4.7)], TERR(0.55), mirror=True)
    # Wings
    p.poly([(0, -1.9), (6.0, -0.4), (6.2, 0.2), (6.0, 0.7), (0, 1.2)], BORD(0.22), mirror=True)
    p.poly([(0, -1.5), (5.7, -0.1), (5.8, 0.2), (5.7, 0.4), (0, 0.8)], TERR(0.5), mirror=True)
    p.poly([(0, -1.5), (5.7, -0.1), (5.7, 0.1), (0, -0.7)], TERR(0.7), mirror=True)
    for s in (-1, 1):
        for x, y in ((1.9, -1.5), (3.7, -1.05)):
            p.box(s * x, y + 0.3, 0.8, 2.0, METAL(0.14), 0.35)
            p.box(s * x, y + 0.45, 0.46, 1.4, METAL(0.55), 0.2)
            p.disc(s * x, y - 0.75, 0.82, METAL(0.8), 0.28)
            p.line([(s * x - 0.75, y - 0.75), (s * x + 0.75, y - 0.75)], METAL(0.2), 0.14, 0.75)
    # Body
    p.curve(
        (0, -5.0),
        [((0.9, -4.9), (1.05, -3.6), (1.05, -2.2)), ((1.05, 1.5), (0.7, 3.8), (0.35, 5.3))],
        BORD(0.22),
    )
    p.curve(
        (0, -4.55),
        [((0.6, -4.5), (0.72, -3.5), (0.72, -2.2)), ((0.72, 1.5), (0.45, 3.8), (0.15, 4.9))],
        TERR(0.6),
    )
    p.curve((0, -4.4), [((0.5, -4.3), (0.55, -3.5), (0.0, -3.35))], METAL(0.14))
    p.box(0, 1.2, 0.24, 2.6, TERR(0.8), 0.1)
    p.box(0, 4.75, 0.24, 1.2, BORD(0.35), 0.1)


def bomb(p):
    p.poly([(0, 0.2), (0.85, 1.6), (0.3, 1.3)], METAL(0.2), mirror=True)
    p.curve((0, -1.6), [((0.75, -1.3), (0.75, 0.4), (0.18, 1.3))], METAL(0.12))
    p.curve((0, -1.25), [((0.42, -1.0), (0.42, 0.2), (0.1, 0.9))], METAL(0.5))


# --------------------------------------------------------------------------
# What moving units leave behind, drawn under them
# --------------------------------------------------------------------------


def wake(p):
    c = p.c
    for s in (-1, 1):
        g = cairo.LinearGradient(0, -2.5, 0, 6.2)
        g.add_color_stop_rgba(0, 1, 0, 0, 0)
        g.add_color_stop_rgba(0.25, 1, 0, 0, 0.75)
        g.add_color_stop_rgba(1, 1, 0, 0, 0)
        c.new_path()
        c.move_to(s * 1.2, -2.6)
        c.curve_to(s * 2.1, -0.5, s * 2.6, 2.5, s * 4.0, 6.2)
        c.curve_to(s * 2.6, 4.2, s * 1.7, 1.5, s * 1.2, -2.6)
        c.set_source(g)
        c.fill()
    # Churned water behind the screw
    g = cairo.LinearGradient(0, 2.0, 0, 6.3)
    g.add_color_stop_rgba(0, 1, 0, 0, 0.55)
    g.add_color_stop_rgba(1, 1, 0, 0, 0)
    c.new_path()
    c.move_to(-0.55, 2.0)
    c.line_to(0.55, 2.0)
    c.curve_to(0.9, 3.5, 1.0, 5.0, 0.4, 6.3)
    c.line_to(-0.4, 6.3)
    c.curve_to(-1.0, 5.0, -0.9, 3.5, -0.55, 2.0)
    c.set_source(g)
    c.fill()


def contrail(p):
    c = p.c
    for s in (-1, 1):
        g = cairo.LinearGradient(0, -5.5, 0, 6.2)
        g.add_color_stop_rgba(0, 1, 0, 0, 0)
        g.add_color_stop_rgba(0.12, 1, 0, 0, 0.5)
        g.add_color_stop_rgba(1, 1, 0, 0, 0)
        c.new_path()
        c.move_to(s * 2.7, -5.8)
        c.line_to(s * 3.0, -5.8)
        c.line_to(s * 3.25, 6.2)
        c.line_to(s * 2.45, 6.2)
        c.close_path()
        c.set_source(g)
        c.fill()


COLUMNS = [
    transport,
    trade_ship,
    warship,
    atom_bomb,
    hydrogen_bomb,
    mirv,
    sam_missile,
    shell,
    mirv_warhead,
    train_engine,
    lambda p: carriage(p, False),
    lambda p: carriage(p, True),
    tank,
    tank_turret,
    fighter,
    bomber,
    bomb,
    wake,
    contrail,
]


def unit_atlas():
    cells = []
    for draw in COLUMNS:
        pen = Pen()
        draw(pen)
        cells.append(pen.pixels())
    return np.concatenate(cells, axis=1)


STRUCTURE_CELL = 64
AIRFIELD_COLUMN = 6


def add_airfield_icon():
    """Puts the airfield after the six older icons of the structure atlas."""
    path = ROOT / "resources/atlases/icon-atlas.png"
    old = Image.open(path).convert("RGBA")
    atlas = Image.new("RGBA", (STRUCTURE_CELL * (AIRFIELD_COLUMN + 1), STRUCTURE_CELL))
    atlas.paste(old.crop((0, 0, STRUCTURE_CELL * AIRFIELD_COLUMN, STRUCTURE_CELL)), (0, 0))
    size = 50
    svg = ROOT / "resources/images/AirfieldIconWhite.svg"
    png = cairosvg.svg2png(url=str(svg), output_width=size, output_height=size)
    icon = Image.open(io.BytesIO(png)).convert("RGBA")
    pad = (STRUCTURE_CELL - size) // 2
    atlas.paste(icon, (STRUCTURE_CELL * AIRFIELD_COLUMN + pad, pad))
    atlas.save(path)


if __name__ == "__main__":
    Image.fromarray(unit_atlas(), "RGBA").save(ROOT / "resources/atlases/unit-atlas.png")
    add_airfield_icon()
