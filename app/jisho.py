"""Word lookup on jisho.org, cached, with the local JMdict copy as a fallback."""
import json
import urllib.error
import urllib.parse
import urllib.request

import analyze
import store

API = "https://jisho.org/api/v1/search/words?keyword="
CACHE_SECONDS = 60 * 60 * 24 * 60


def _fetch(q):
    req = urllib.request.Request(API + urllib.parse.quote(q), headers={"User-Agent": "Mozilla/5.0 (local reader)"})
    with urllib.request.urlopen(req, timeout=8) as r:
        data = json.load(r)["data"]
    out = []
    for d in data[:12]:
        forms = [{"word": j.get("word") or j.get("reading", ""), "reading": j.get("reading", "")} for j in d["japanese"]]
        senses = [{"pos": s["parts_of_speech"], "defs": s["english_definitions"], "tags": s["tags"] + s["info"]}
                  for s in d["senses"] if "Wikipedia definition" not in s["parts_of_speech"]]
        if forms and senses:
            out.append({"forms": forms, "senses": senses, "common": bool(d.get("is_common")),
                        "jlpt": [x.replace("jlpt-", "").upper() for x in d.get("jlpt", [])]})
    return out


def _local(q):
    out = []
    for e in analyze.entries(q)[:8]:
        kana = [r["t"] for r in e["r"]]
        words = [k["t"] for k in e["k"] if not k["rare"]] or [k["t"] for k in e["k"]] or kana
        out.append({"forms": [{"word": w, "reading": kana[0]} for w in words], "jlpt": [],
                    "common": any(x["p"] for x in e["k"] + e["r"]),
                    "senses": [{"pos": s["pos"], "defs": s["gloss"],
                                     "tags": ["Usually written using kana alone" if m == "uk" else m for m in s["misc"]]} for s in e["s"]]})
    return out


def lookup(db, q, reading=""):
    row = db.execute("SELECT * FROM jisho WHERE q=?", (q,)).fetchone()
    source = "jisho"
    if row and store.now() - row["fetched"] < CACHE_SECONDS:
        results = json.loads(row["data"])
    else:
        try:
            results = _fetch(q)
            db.execute("INSERT OR REPLACE INTO jisho VALUES(?,?,?)",
                       (q, json.dumps(results, ensure_ascii=False), store.now()))
            db.commit()
        except (urllib.error.URLError, OSError, ValueError, KeyError):
            results, source = _local(q), "local"

    def rank(r):
        exact = any(f["word"] == q or f["reading"] == q for f in r["forms"])
        read = any(analyze.hira(f["reading"]) == reading for f in r["forms"]) if reading else True
        word = any(f["word"] == q for f in r["forms"])
        return (not (exact and read), not word, not r["common"])

    return {"source": source, "results": sorted(results, key=rank)[:8]}
