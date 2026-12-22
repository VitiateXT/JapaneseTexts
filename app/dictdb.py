"""Local dictionaries (JMdict + KANJIDIC2, the same data Jisho uses), stored in SQLite.

Build once with:  python app/dictdb.py JMdict_e.gz kanjidic2.xml.gz
"""
import gzip
import json
import os
import re
import sqlite3
import sys
import xml.etree.ElementTree as ET

PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "dict.db")


def _priority(tags):
    score = 0
    for t in tags:
        if t in ("ichi1", "news1", "spec1", "gai1"):
            score += 10
        elif t in ("ichi2", "news2", "spec2", "gai2"):
            score += 4
        elif t.startswith("nf"):
            score += max(0, 12 - int(t[2:]) // 4)
    return score


def _xml(path):
    raw = gzip.open(path, "rt", encoding="utf-8").read()
    raw = re.sub(r"<!DOCTYPE.*?\]>", "", raw, count=1, flags=re.S)
    # Keep the short codes (&v5r; -> v5r) instead of their long descriptions.
    return ET.fromstring(re.sub(r"&(?!amp;|lt;|gt;|quot;|apos;|#)([\w-]+);", r"\1", raw))


def build(jmdict, kanjidic, path=PATH):
    tmp = path + ".tmp"
    if os.path.exists(tmp):
        os.remove(tmp)
    db = sqlite3.connect(tmp)
    db.executescript("""
        CREATE TABLE entry(id INTEGER PRIMARY KEY, data TEXT);
        CREATE TABLE form(form TEXT, id INTEGER, pri INTEGER);
        CREATE TABLE kanji(ch TEXT PRIMARY KEY, data TEXT);
    """)
    for e in _xml(jmdict).iter("entry"):
        eid = int(e.findtext("ent_seq"))
        kanji, kana = [], []
        for k in e.iter("k_ele"):
            info = [i.text for i in k.iter("ke_inf")]
            kanji.append({"t": k.findtext("keb"), "p": _priority([p.text for p in k.iter("ke_pri")]),
                          "rare": bool({"sK", "rK", "oK", "iK"} & set(info))})
        for r in e.iter("r_ele"):
            info = [i.text for i in r.iter("re_inf")]
            kana.append({"t": r.findtext("reb"), "p": _priority([p.text for p in r.iter("re_pri")]),
                         "only": [x.text for x in r.iter("re_restr")],
                         "rare": bool({"sk", "ok", "ik"} & set(info))})
        senses, pos = [], []
        for s in e.iter("sense"):
            pos = [p.text for p in s.iter("pos")] or pos  # pos carries over to later senses
            senses.append({"pos": pos, "misc": [m.text for m in s.iter("misc")],
                           "gloss": [g.text for g in s.iter("gloss") if g.text]})
        db.execute("INSERT INTO entry VALUES(?,?)",
                   (eid, json.dumps({"id": eid, "k": kanji, "r": kana, "s": senses}, ensure_ascii=False)))
        db.executemany("INSERT INTO form VALUES(?,?,?)", [(f["t"], eid, f["p"]) for f in kanji + kana])
    for c in _xml(kanjidic).iter("character"):
        rm = c.find("reading_meaning")
        on, kun, mean, nanori = [], [], [], []
        if rm is not None:
            on = [r.text for r in rm.iter("reading") if r.get("r_type") == "ja_on"]
            kun = [r.text for r in rm.iter("reading") if r.get("r_type") == "ja_kun"]
            mean = [m.text for m in rm.iter("meaning") if m.get("m_lang") is None]
            nanori = [n.text for n in rm.iter("nanori")]
        misc = c.find("misc")
        db.execute("INSERT INTO kanji VALUES(?,?)", (c.findtext("literal"), json.dumps({
            "ch": c.findtext("literal"), "on": on, "kun": kun, "meanings": mean, "nanori": nanori,
            "strokes": int(misc.findtext("stroke_count")), "grade": misc.findtext("grade"),
            "freq": misc.findtext("freq")}, ensure_ascii=False)))
    db.executescript("CREATE INDEX form_ix ON form(form); ANALYZE;")
    db.commit()
    db.close()
    os.replace(tmp, path)


if __name__ == "__main__":
    build(sys.argv[1], sys.argv[2])
    db = sqlite3.connect(PATH)
    print(*(f"{t}: {db.execute(f'SELECT count(*) FROM {t}').fetchone()[0]}" for t in ("entry", "form", "kanji")))
