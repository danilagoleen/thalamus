#!/usr/bin/env python3
"""Generate the THALAMUS β app icon (1024x1024 PNG, no dependencies).

A dark square, a time spine, and a small task tree: one root, two branches,
three leaves. Run from the repo root: python3 scripts/make_icon.py
"""
import struct
import zlib

W = H = 1024
BG = (15, 17, 21, 255)
LINE = (60, 70, 88, 255)
NODE = (106, 169, 255, 255)
LEAF = (34, 197, 94, 255)

pixels = bytearray(BG * (W * H))


def put(x, y, color):
    if 0 <= x < W and 0 <= y < H:
        i = (y * W + x) * 4
        pixels[i:i + 4] = bytes(color)


def disc(cx, cy, radius, color):
    r2 = radius * radius
    for y in range(max(0, cy - radius), min(H, cy + radius + 1)):
        for x in range(max(0, cx - radius), min(W, cx + radius + 1)):
            if (x - cx) ** 2 + (y - cy) ** 2 <= r2:
                put(x, y, color)


def segment(x0, y0, x1, y1, width, color):
    dx, dy = x1 - x0, y1 - y0
    steps = max(1, int(max(abs(dx), abs(dy))))
    for s in range(steps + 1):
        t = s / steps
        x, y = x0 + dx * t, y0 + dy * t
        disc(int(x), int(y), width // 2, color)


# Time spine
segment(300, 140, 300, 884, 10, LINE)

# Root and branches (a task tree growing in time, top to bottom)
root = (300, 200)
disc(*root, 46, NODE)
for (bx, by), leaves in (((560, 380), [(560, 560), (760, 470)]), ((560, 680), [(760, 780)])):
    segment(root[0], root[1], bx, by, 10, LINE)
    disc(bx, by, 34, NODE)
    for lx, ly in leaves:
        segment(bx, by, lx, ly, 8, LINE)
        disc(lx, ly, 26, LEAF)

# Rounded-ish frame
for i in range(6):
    for x in range(40 + i, W - 40 - i):
        put(x, 40 + i, LINE)
        put(x, H - 41 - i, LINE)
    for y in range(40 + i, H - 40 - i):
        put(40 + i, y, LINE)
        put(W - 41 - i, y, LINE)

raw = b"".join(b"\x00" + bytes(pixels[y * W * 4:(y + 1) * W * 4]) for y in range(H))


def chunk(kind, data):
    body = kind + data
    return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)


png = (
    b"\x89PNG\r\n\x1a\n"
    + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 6, 0, 0, 0))
    + chunk(b"IDAT", zlib.compress(raw, 9))
    + chunk(b"IEND", b"")
)
with open("app-icon.png", "wb") as fh:
    fh.write(png)
print("wrote app-icon.png")
