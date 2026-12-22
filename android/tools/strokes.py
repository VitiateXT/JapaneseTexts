"""KanjiVG -> www/strokes.json: for each character its stroke paths (to draw) and sampled points (to compare).

    python tools/strokes.py kanjivg.xml.gz ../data/dict.db out.json
"""
import gzip
import json
import re
import sqlite3
import sys
import xml.etree.ElementTree as ET

N = 12  # points per stroke; www/strokes.js uses the same number


def flatten(d):
    """SVG path (M, C, S, L and relative forms) -> list of points."""
    tok = re.findall(r"[A-Za-z]|-?(?:\d+\.\d*|\.\d+|\d+)(?:e-?\d+)?", d)
    pts, i, cmd, x, y, cx, cy = [], 0, None, 0.0, 0.0, 0.0, 0.0
    while i < len(tok):
        if tok[i].isalpha():
            cmd = tok[i]
            i += 1
        n = {"m": 2, "l": 2, "c": 6, "s": 4, "z": 0}[cmd.lower()]
        v = [float(t) for t in tok[i:i + n]]
        i += n
        if cmd.islower():
            v = [a + (x if k % 2 == 0 else y) for k, a in enumerate(v)]
        c = cmd.lower()
        if c in "ml":
            x, y = v
            pts.append((x, y))
            cx, cy = x, y
            if c == "m":
                cmd = "l" if cmd == "m" else "L"
        elif c in "cs":
            if c == "s":
                v = [2 * x - cx, 2 * y - cy] + v
            x1, y1, x2, y2, x3, y3 = v
            for k in range(1, 17):
                t = k / 16
                u = 1 - t
                pts.append((u**3 * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t**3 * x3,
                            u**3 * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t**3 * y3))
            x, y, cx, cy = x3, y3, x2, y2
    return pts


def resample(pts, n=N):
    d = [0.0]
    for (a, b), (c, e) in zip(pts, pts[1:]):
        d.append(d[-1] + ((a - c) ** 2 + (b - e) ** 2) ** 0.5)
    out, j = [], 0
    for k in range(n):
        t = d[-1] * k / (n - 1)
        while j < len(d) - 2 and d[j + 1] < t:
            j += 1
        s = d[j + 1] - d[j] if len(d) > 1 else 0
        f = (t - d[j]) / s if s else 0
        a, b = pts[j], pts[min(j + 1, len(pts) - 1)]
        out.append((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f))
    return out


def main(src, dictdb, dest):
    db = sqlite3.connect(f"file:{dictdb}?mode=ro", uri=True)
    info = {ch: json.loads(d) for ch, d in db.execute("SELECT ch, data FROM kanji")}
    raw = gzip.open(src, "rt", encoding="utf-8").read()
    raw = re.sub(r"<!DOCTYPE.*?\]>", "", raw, count=1, flags=re.S).replace("kvg:", "")
    out = {}
    for k in ET.fromstring(raw).iter("kanji"):
        code = k.get("id").split("_")[1]
        if not re.fullmatch(r"[0-9a-f]+", code):
            continue  # written variants
        ch = chr(int(code, 16))
        kana = "\u3041" <= ch <= "\u3096" or "\u30a1" <= ch <= "\u30fc"
        if not kana and ch not in info:
            continue
        paths = [p.get("d") for p in k.iter("path")]
        # f: how common it is (0 = most common), used only to settle close calls
        i = info.get(ch, {})
        f = 0 if kana else int(i["freq"]) if i.get("freq") else 2600 if i.get("grade") else 4000
        pts = [[round(c * 2) for p in resample(flatten(d)) for c in p] for d in paths]  # half units
        out[ch] = {"d": paths, "p": pts, "f": f}
    with open(dest, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))
    print(len(out), "characters")


main(*sys.argv[1:])
