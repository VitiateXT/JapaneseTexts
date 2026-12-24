"""Write the PC app's breakdown of every library paragraph, for ParityTest."""
import glob
import gzip
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
sys.path.insert(0, os.path.join(ROOT, "app"))
import analyze  # noqa: E402


def one(path):
    d = json.load(open(path, encoding="utf-8"))
    names, phrases = d.get("names") or {}, d.get("phrases") or {}
    return "".join(json.dumps({"id": d["id"], "i": i, "text": p["text"], "ruby": p["ruby"], "names": names, "phrases": phrases,
                               "out": analyze.analyse(p["text"], p["ruby"], names, phrases)}, ensure_ascii=False) + "\n"
                   for i, p in enumerate(d["paragraphs"]))


if __name__ == "__main__":
    with ProcessPoolExecutor(6) as ex, gzip.open(sys.argv[1], "wt", encoding="utf-8", compresslevel=1) as out:
        for part in ex.map(one, sorted(glob.glob(os.path.join(ROOT, "texts", "[ak][zc]*.json")))):
            out.write(part)
