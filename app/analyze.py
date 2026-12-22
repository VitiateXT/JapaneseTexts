"""Split Japanese text into clickable pieces, each with a reading and a literal gloss."""
import json
import re
import sqlite3
import threading
from functools import lru_cache

from sudachipy import Dictionary, SplitMode

import dictdb
import glosses

_local = threading.local()
_KANJI = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf々〆ヶ]")
_PHRASES = re.compile("(" + "|".join(map(re.escape, glosses.PHRASES)) + ")")
_NUMBER = re.compile(r"[0-9０-９一二三四五六七八九十百千]+|ひと|ふた|みっ|よっ|いつ|むっ|やっ")
_CONTENT = {"名詞", "動詞", "形容詞", "形状詞", "副詞", "代名詞", "連体詞", "接頭辞", "接尾辞", "感動詞", "接続詞"}

# Sudachi part of speech -> matching JMdict codes (by prefix)
_POS = {
    "名詞": ("n", "vs", "adj-na", "adj-no", "ctr", "num", "pn", "suf"), "代名詞": ("pn", "n"),
    "動詞": ("v",), "形容詞": ("adj-i", "adj-ix", "aux-adj"), "形状詞": ("adj-na", "adj-t", "adj-no", "n"),
    "副詞": ("adv", "n-adv", "adj-na"), "連体詞": ("adj-pn", "adj-f"), "接続詞": ("conj",), "感動詞": ("int", "exp"),
    "接頭辞": ("pref", "n-pref"), "接尾辞": ("suf", "n-suf", "ctr"), "助詞": ("prt",), "助動詞": ("aux", "cop"),
}


def _db():
    if not hasattr(_local, "db"):
        _local.db = sqlite3.connect(f"file:{dictdb.PATH}?mode=ro", uri=True)
        _local.tok = Dictionary(dict="core").tokenizer()
    return _local.db


def _tokenizer():
    _db()
    return _local.tok


def hira(s):
    return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in s)


# ---------------------------------------------------------------- dictionary

@lru_cache(maxsize=60000)
def entries(form):
    rows = _db().execute("SELECT e.data FROM form f JOIN entry e ON e.id=f.id WHERE f.form=? "
                         "GROUP BY e.id ORDER BY max(f.pri) DESC, e.id LIMIT 60", (form,)).fetchall()
    return tuple(json.loads(r[0]) for r in rows)


def kanji(ch):
    row = _db().execute("SELECT data FROM kanji WHERE ch=?", (ch,)).fetchone()
    return json.loads(row[0]) if row else None


def _pos_ok(sense, pos):
    want = _POS.get(pos, ())
    return any(p == w or (w == "v" and p.startswith("v") and p != "vs") or p.startswith(w + "-") for p in sense["pos"] for w in want)


def _score(entry, forms, reading, pos):
    texts = {k["t"]: k for k in entry["k"]}
    kana = {r["t"]: r for r in entry["r"]}
    score = 0
    if forms[0] in texts or forms[0] in kana:
        score += 12
    f = texts.get(forms[0]) or kana.get(forms[0])
    if f and f["rare"]:
        score -= 10
    readings = {hira(r) for r in kana}
    if reading:
        score += 25 if hira(reading) in readings else -15
    if any(_pos_ok(s, pos) for s in entry["s"]):
        score += 20
    if entry["s"] and _pos_ok(entry["s"][0], pos):
        score += 6
    if not _KANJI.search(forms[0]):
        # Written in kana: prefer words that usually are, and the kanji the tokenizer suggests
        if not entry["k"] or any("uk" in s["misc"] for s in entry["s"]):
            score += 10
        if len(forms) > 1 and forms[1] in texts:
            score += 20
        if pos == "副詞" and any("on-mim" in s["misc"] for s in entry["s"]):
            score += 10
    if entry["s"] and {"arch", "obs", "rare"} & set(entry["s"][0]["misc"]):
        score -= 12
    return score + max([x["p"] for x in entry["k"] + entry["r"]] or [0]) * 0.6


@lru_cache(maxsize=60000)
def best(forms, reading, pos):
    found = {}
    for f in forms:
        for e in entries(f):
            found[e["id"]] = e
    if not found:
        return None
    return max(found.values(), key=lambda e: _score(e, forms, reading, pos))


def short_gloss(entry, pos):
    senses = [s for s in entry["s"] if _pos_ok(s, pos)] or entry["s"]
    senses = [s for s in senses if not {"arch", "obs"} & set(s["misc"])] or senses
    for g in senses[0]["gloss"]:
        while re.search(r"\([^()]*\)", g):
            g = re.sub(r"\s*\([^()]*\)", "", g).strip()
        g = re.sub(r"^(to|a|an|the) (?=\w)", "", g)
        if g:
            return g if len(g) <= 26 else " ".join(g.split()[:4])
    return senses[0]["gloss"][0] if senses[0]["gloss"] else ""


# ---------------------------------------------------------------- readings

def align(surface, reading):
    """Spread a reading over a surface: 食べ物 + たべもの -> [(食,た),(べ,None),(物,もの)]"""
    if not _KANJI.search(surface) and not re.search(r"[0-9０-９A-Za-zＡ-Ｚａ-ｚ]", surface):
        return [[surface, None]]
    parts = re.findall(r"[\u3040-\u30ff]+|[^\u3040-\u30ff]+", surface)
    pat = "".join(re.escape(hira(p)) if re.match(r"[\u3040-\u30ff]", p) else "(.+?)" for p in parts)
    m = re.fullmatch(pat, hira(reading))
    if not m:
        return [[surface, hira(reading)]]
    groups = iter(m.groups())
    return [[p, None] if re.match(r"[\u3040-\u30ff]", p) else [p, next(groups)] for p in parts]


def _plain(furi):
    return "".join(hira(r) if r else hira(t) for t, r in furi)


@lru_cache(maxsize=20000)
def _guess_reading(word):
    return hira("".join(m.reading_form() for m in _tokenizer().tokenize(word, SplitMode.C)))


def _dict_reading(tok):
    """Reading of the dictionary form, keeping a reading printed in the book."""
    lemma, surface = tok["lemma"], tok["s"]
    if lemma == surface:
        return _plain(tok["furi"])
    if lemma.endswith("来る"):
        return _guess_reading(lemma)
    if lemma in ("言う", "云う"):
        return "いう"
    n = 0
    while n < min(len(lemma), len(surface)) and lemma[n] == surface[n]:
        n += 1
    stem = tok["furi"]
    if tok["ruby"] and stem[0][1] and lemma.startswith(stem[0][0]) and not _KANJI.search(lemma[len(stem[0][0]):]):
        return hira(stem[0][1]) + hira(lemma[len(stem[0][0]):])
    return _guess_reading(lemma)


# ---------------------------------------------------------------- tokens

def _raw_tokens(text):
    out = []
    start = 0
    for part in _PHRASES.split(text):
        if part in glosses.PHRASES:
            kana, pos, _ = glosses.PHRASES[part]
            out.append({"s": part, "a": start, "b": start + len(part), "lemma": part, "norm": part, "kana": kana,
                        "pos": pos, "sub": "phrase", "sub2": "*", "form": "*", "ruby": False})
        elif part:
            for m in _tokenizer().tokenize(part, SplitMode.B):
                p = m.part_of_speech()
                out.append({"s": m.surface(), "a": start + m.begin(), "b": start + m.end(),
                            "lemma": m.dictionary_form(), "norm": m.normalized_form(), "kana": hira(m.reading_form()),
                            "pos": p[0], "sub": p[1], "sub2": p[2], "form": p[5], "ruby": False})
        start += len(part)
    return out


def _join(ts, **extra):
    last = ts[-1]
    t = dict(ts[0], s="".join(x["s"] for x in ts), b=last["b"],
             lemma="".join(x["s"] for x in ts[:-1]) + last["lemma"], kana="".join(x["kana"] for x in ts),
             pos=last["pos"], sub=last["sub"], sub2=last["sub2"], form=last["form"])
    t["norm"] = t["lemma"]
    t.update(extra)
    return t


def _merge_dictionary_words(ts):
    """Join neighbours that are one dictionary word, such as お+ばあ+さん or 流れ+出す."""
    out, i = [], 0
    while i < len(ts):
        joined = None
        opening = i == 0 or ts[i - 1]["pos"] in ("補助記号", "空白")
        for n in range(min(5, len(ts) - i), 1, -1):
            run = ts[i:i + n]
            text = "".join(x["s"] for x in run)
            if (text in glosses.FIXED and run[0]["pos"] == "助詞") or (opening and text in glosses.OPENERS):
                joined = _join(run, pos="助詞" if text in glosses.FIXED else "接続詞", sub="fixed", lemma=text, norm=text)
                break
            if n == 2 and run[1]["s"] in ("つ", "人") and _NUMBER.fullmatch(run[0]["s"]) and entries(text):
                joined = _join(run, pos="名詞", kana=hira(entries(text)[0]["r"][0]["t"]))
                break
            if n == 2 and run[0]["pos"] == "副詞" and run[1]["s"] == "と" and entries(text):
                joined = _join(run, pos="副詞", sub="一般", lemma=text, norm=text)  # ぐっと, せっせと
                break
            if any(x["pos"] not in _CONTENT or x["sub"] == "phrase" for x in run) or any(x["sub"] == "数詞" for x in run):
                continue
            if run[0]["pos"] in ("動詞", "形容詞") and run[-1]["pos"] not in ("動詞", "形容詞", "名詞", "接尾辞"):
                continue
            if run[0]["pos"] in ("連体詞", "接続詞", "感動詞") or (run[-1]["lemma"] in ("する", "なる", "ある", "いる")):
                continue
            lemma = "".join(x["s"] for x in run[:-1]) + run[-1]["lemma"]
            if len(lemma) < 2:
                continue
            reading = hira("".join(x["kana"] for x in run[:-1]) + _guess_reading(run[-1]["lemma"]))
            hits = [e for e in entries(lemma) if reading in {hira(r["t"]) for r in e["r"]}]
            pos = {"動詞的": "動詞", "形容詞的": "形容詞", "形状詞的": "形状詞"}.get(run[-1]["sub"], "名詞") \
                if run[-1]["pos"] == "接尾辞" else run[-1]["pos"]
            hits = [e for e in hits if any(_pos_ok(s, pos) or "int" in s["pos"] for s in e["s"])]
            if not _KANJI.search(lemma):  # kana runs collide easily, so ask for a common word
                hits = [e for e in hits if any(x["p"] for x in e["k"] + e["r"]) or run[0]["pos"] == "接頭辞"]
            if hits:
                joined = _join(run, pos=pos)
                break
        if joined:
            out.append(joined)
            i += n
        else:
            out.append(ts[i])
            i += 1
    return out


def _apply_ruby(ts, ruby):
    """Give every token furigana; the book's own ruby wins over the tokenizer's guess."""
    for start, end, reading in ruby:  # a ruby span must not be cut by a token boundary
        idx = [i for i, t in enumerate(ts) if t["a"] < end and t["b"] > start]
        if len(idx) > 1:
            part = ts[idx[0]:idx[-1] + 1]
            guess, pos = "", part[0]["a"]
            for t in part:
                for s, r in align(t["s"], t["kana"]):
                    if start <= pos and pos + len(s) <= end:
                        guess += r or hira(s)
                    elif pos < end and pos + len(s) > start:
                        guess += "?"
                    pos += len(s)
            if guess == hira(reading):
                continue  # the tokenizer already reads both words the way the book does
            ts[idx[0]:idx[-1] + 1] = [_join(part, pos="名詞" if part[-1]["pos"] == "接尾辞" else part[-1]["pos"])]
    for t in ts:
        spans = [r for r in ruby if t["a"] <= r[0] and r[1] <= t["b"]]
        if not spans:
            t["furi"] = align(t["s"], t["kana"]) if t["pos"] not in ("補助記号", "空白", "記号") else [[t["s"], None]]
            if any(c.isdigit() for c in t["s"]):
                t["furi"] = [[t["s"], None]]
            continue
        guess = {}
        pos = t["a"]
        for s, r in align(t["s"], t["kana"]):
            guess[pos] = (s, r)
            pos += len(s)
        furi, pos = [], t["a"]
        for a, b, r in sorted(spans):
            while pos < a:
                s, g = guess.get(pos, (None, None))
                if s and pos + len(s) <= a:
                    furi.append([s, g])
                    pos += len(s)
                else:
                    furi.append([t["s"][pos - t["a"]:a - t["a"]], None])
                    pos = a
            furi.append([t["s"][a - t["a"]:b - t["a"]], r])
            pos = b
        while pos < t["b"]:
            s, g = guess.get(pos, (None, None))
            if not s:
                s, g = t["s"][pos - t["a"]:], None
            furi.append([s, g])
            pos += len(s)
        t["furi"], t["ruby"] = furi, True
    return ts


def _gloss(t, prev, nxt, before):
    """Return (gloss, explanation, dictionary entry or None). `before` is the piece just before, even punctuation."""
    pos, lemma, s = t["pos"], t["lemma"], t["s"]
    if t["sub"] == "fixed":
        return (*(glosses.FIXED.get(s) or glosses.OPENERS[s]), None)
    if t["sub"] == "phrase":
        return glosses.PHRASES[s][2], None, best((s, t["kana"]), t["kana"], pos)
    if pos == "助詞":
        base = {"で": "て"}.get(lemma, lemma) if t["sub"] == "接続助詞" else lemma
        hit = glosses.PARTICLES.get((base, t["sub"]))
        if hit is None:
            hit = next((v for (w, _), v in glosses.PARTICLES.items() if w == base), None)
        if hit and base == "と" and t["sub"] == "格助詞":
            if prev is None or prev["pos"] in ("動詞", "助動詞", "形容詞", "助詞") or (nxt and nxt["lemma"] in glosses.QUOTING):
                return "“…”", hit[1], None
            if nxt and nxt["pos"] in ("名詞", "代名詞", "接頭辞"):
                return "and", hit[1], None
        if hit:
            return (*hit, None)
    if pos == "助動詞":
        hit = glosses.AUX_SURFACE.get((lemma, s)) or glosses.AUXILIARIES.get(lemma)
        if s == "です" and prev and (prev["pos"] == "形容詞" or prev["lemma"] in ("た", "ない", "たい")):
            return "(polite)", glosses.AUXILIARIES["です"][1], None
        if hit:
            return (*hit, None)
    if t.get("helper"):
        hit = glosses.HELPERS.get(_guess_reading(lemma))
        if hit:
            return (*hit, None)
    reading = _dict_reading(t)
    numbered = prev and (prev["sub"] == "数詞" or _NUMBER.fullmatch(prev["s"]))
    entry = best(tuple(dict.fromkeys((lemma, t["norm"], s))), None if numbered else reading, pos)
    if before and before["s"] in "（(" and nxt and nxt["s"] in "）)" and s in glosses.WEEKDAYS:
        return glosses.WEEKDAYS[s], "Day of the week.", entry
    if numbered and s in glosses.COUNTERS:
        return glosses.COUNTERS[s], "Counter or unit after a number.", entry
    m = re.fullmatch(r"([0-9０-９]+)(\D+)", s)
    if m:
        return f"{m[1]}-{glosses.COUNTERS.get(m[2], m[2])}", "Number with a counter.", entry
    if s in ("ください", "下さい"):
        return "please", "Polite request.", entry
    if re.fullmatch(r"[A-Za-zＡ-Ｚａ-ｚ%&]+", s) and not entry:
        return s, None, None
    fixed = glosses.WORDS.get((lemma, pos))
    if fixed:
        return fixed, None, entry
    if t["sub"] == "固有名詞":
        known = entry and any(x["p"] for x in entry["k"] + entry["r"]) and hira(reading) in {hira(r["t"]) for r in entry["r"]}
        if t["sub2"] == "人名" or not known:
            return "(name)", "A name of a person or place.", entry if known else None
    if t["sub"] == "数詞":
        return (s if s.isdigit() else short_gloss(entry, pos) if entry else s), "Number.", entry
    if not entry:
        return "", None, None
    gloss = short_gloss(entry, pos)
    if pos == "動詞" and t["form"].startswith("意志推量形"):
        return "let’s-" + gloss, "Volitional form: “let’s / I’ll / try to”.", entry
    if pos == "動詞" and t["form"].startswith("命令形"):
        return gloss + "!", "Command form.", entry
    return gloss, None, entry


def analyse(text, ruby=(), names=None):
    """One paragraph -> list of pieces. Pieces with "join" belong to the word before them."""
    ts = _apply_ruby(_merge_dictionary_words(_raw_tokens(text)), [list(r) for r in ruby])
    out = []
    prev = None
    for i, t in enumerate(ts):
        nxt = ts[i + 1] if i + 1 < len(ts) else None
        if t["pos"] in ("補助記号", "空白", "記号"):
            out.append({"s": t["s"], "type": "space" if not t["s"].strip() else "punct"})
            prev = None
            continue
        after_te = prev and prev["pos"] == "助詞" and prev["sub"] == "接続助詞" and prev["lemma"] in ("て", "で")
        t["helper"] = bool(after_te and t["pos"] == "動詞" and t["sub"] == "非自立可能"
                           and glosses.HELPERS.get(_guess_reading(t["lemma"])))
        verbal = prev and prev["pos"] in ("動詞", "形容詞", "助動詞")
        join = bool(prev and (t["helper"] or (t["pos"] == "助動詞" and verbal)
                              or (t["pos"] == "助詞" and verbal and t["sub"] == "接続助詞"
                                  and t["lemma"] in ("て", "で", "ば", "ながら"))
                              or (t["lemma"] == "たり" and verbal)
                              or t["pos"] == "接尾辞" or prev["pos"] == "接頭辞"))
        gloss, note, entry = _gloss(t, prev, nxt, ts[i - 1] if i else None)
        if names and t["s"] in names:
            gloss, note, entry = names[t["s"]], "Name in this story.", None
        kind = ("particle" if t["pos"] == "助詞" else "ending" if t["pos"] == "助動詞" or t["helper"] else "word")
        lemma_kana = _dict_reading(t)
        out.append({"s": t["s"], "type": kind, "furi": t["furi"], "kana": _plain(t["furi"]), "gloss": gloss,
                    "note": note, "lemma": t["lemma"], "lemmaKana": lemma_kana, "pos": t["pos"], "sub": t["sub"],
                    "join": join, "entry": entry["id"] if entry else None})
        prev = t
    return out


def sentences(pieces):
    """Group pieces into sentences, keeping closing brackets with their sentence."""
    out, cur, ended = [], [], False
    for p in pieces:
        closing = p["type"] == "punct" and all(c in "」』）)。！？!?…～ー" for c in p["s"])
        if ended and not closing:
            out.append(cur)
            cur, ended = [], False
        cur.append(p)
        if p["type"] == "punct" and any(c in "。！？!?" for c in p["s"]):
            ended = True
    if cur:
        out.append(cur)
    return out
