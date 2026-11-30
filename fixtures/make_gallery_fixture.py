"""Writes fixtures/gallery.jsonl from fixtures/images.jsonl: the same chat, with two more images in the last reply.

Run:  python3 -I fixtures/make_gallery_fixture.py
"""
import base64
import json
import struct
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXTRA = [("a funnel", "https://example.com/signup-funnel.png"), ("a heatmap", "https://example.com/signup-heatmap.png")]


def png(width, height, paint_row):
    rows = b"".join(b"\0" + paint_row(y) for y in range(height))

    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))


def boxes(width, height, background, layout):
    def paint_row(y):
        row = bytearray(bytes(background) * width)
        for (left, top, right, bottom), color in layout:
            if top <= y < bottom:
                row[left * 3:right * 3] = bytes(color) * (right - left)
        return bytes(row)
    return png(width, height, paint_row)


def funnel_png():
    tints = [(59, 130, 246), (99, 102, 241), (139, 92, 246), (16, 185, 129)]
    layout = [((40 + 40 * i, 40 + 72 * i, 600 - 40 * i, 96 + 72 * i), tint) for i, tint in enumerate(tints)]
    return boxes(640, 360, (249, 250, 251), layout)


def heatmap_png():
    cols, rows, cell, gap = 24, 15, 96, 4
    layout = []
    for row in range(rows):
        for col in range(cols):
            heat = (col * 7 + row * 11 + (col * row) % 13) % 20 / 19
            color = (int(239 - 180 * heat), int(246 - 116 * heat), int(255 - 9 * heat))
            layout.append(((col * cell + gap, row * cell + gap, (col + 1) * cell - gap, (row + 1) * cell - gap), color))
    return boxes(cols * cell, rows * cell, (255, 255, 255), layout)


def main():
    lines = (HERE / "images.jsonl").read_text().splitlines()
    header = json.loads(lines[0])
    header["media"] = {**header["media"], EXTRA[0][1]: base64.b64encode(funnel_png()).decode(),
                       EXTRA[1][1]: base64.b64encode(heatmap_png()).decode()}
    more = "".join(f"\n\n![{alt}]({url})" for alt, url in EXTRA)
    steps = [json.loads(line) for line in lines[1:]]
    deltas = [step for step in steps if step.get("push", {}).get("params", {}).get("type") == "message.delta"]
    deltas[-1]["push"]["params"]["payload"]["text"] += more
    for step in steps:
        for row in step.get("stored", []):
            if row.get("row_id") == 4:
                row["text"] += more
    out = [json.dumps(header)] + [json.dumps(step) for step in steps]
    (HERE / "gallery.jsonl").write_text("\n".join(out) + "\n")


if __name__ == "__main__":
    main()
