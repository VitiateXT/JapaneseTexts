"""Japanese reader: a small web app that listens on this computer only."""
import glob
import io
import json
import os
import re
import sys
import threading
import webbrowser

from flask import Flask, abort, g, jsonify, request, send_file, send_from_directory

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import analyze  # noqa: E402
import anki  # noqa: E402
import aozora  # noqa: E402
import jisho  # noqa: E402
import store  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEXTS = os.path.join(ROOT, "texts")
TRANSLATIONS = os.path.join(ROOT, "translations")
PORT = int(os.environ.get("PORT", "5177"))
PAGE_CHARS = 1100
MAX_TEXT = 2_000_000

app = Flask(__name__, static_folder="static", static_url_path="/static")
app.json.ensure_ascii = False
app.config["MAX_CONTENT_LENGTH"] = 8_000_000
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0


@app.before_request
def only_this_computer():
    # Bound to 127.0.0.1 already; this also stops other websites from reaching the app through the browser.
    if request.host.split(":")[0] not in ("127.0.0.1", "localhost"):
        abort(403)
    if request.method not in ("GET", "HEAD"):
        origin = request.headers.get("Origin")
        if origin and origin not in (f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"):
            abort(403)
        if request.method == "POST" and not request.is_json:
            abort(415)


def db():
    if "db" not in g:
        g.db = store.connect()
    return g.db


@app.teardown_appcontext
def close_db(_):
    if "db" in g:
        g.pop("db").close()


@app.errorhandler(400)
@app.errorhandler(404)
def as_json(e):
    return jsonify(error=e.description), e.code


# ------------------------------------------------------------------ texts

_cache = {}


def load(text_id):
    if not re.fullmatch(r"[a-z0-9-]+", text_id):
        abort(404, "No such text.")
    path = os.path.join(TEXTS, text_id + ".json")
    if not os.path.exists(path):
        abort(404, "No such text.")
    stamp = os.stat(path).st_mtime_ns
    if _cache.get(text_id, (None,))[0] != stamp:
        with open(path, encoding="utf-8") as f:
            _cache[text_id] = (stamp, json.load(f))
    return _cache[text_id][1]


def translations(text_id):
    """For each paragraph the English of each sentence (null where there is nothing to translate). Texts the user added have none."""
    path = os.path.join(TRANSLATIONS, text_id + ".json")
    if text_id.startswith("own-") or not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def pages(text):
    out, cur, size = [], [], 0
    for p in text["paragraphs"]:
        if cur and size + len(p["text"]) > PAGE_CHARS:
            out.append(cur)
            cur, size = [], 0
        cur.append(p)
        size += len(p["text"])
    return out + [cur] if cur else out


@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/audio/<path:name>")
def audio(name):
    return send_from_directory(os.path.join(ROOT, "audio"), name)


@app.get("/api/texts")
def texts():
    out = []
    for path in glob.glob(os.path.join(TEXTS, "*.json")):
        t = load(os.path.basename(path)[:-5])
        meta = {k: v for k, v in t.items() if k not in ("paragraphs", "names", "phrases")}
        out.append(meta | {"pages": len(pages(t))})
    return jsonify(sorted(out, key=lambda t: t["order"]))


@app.get("/api/texts/<text_id>")
def text(text_id):
    t = load(text_id)
    ps = pages(t)
    n = min(max(request.args.get("page", 0, type=int), 0), len(ps) - 1)
    own = {r["word"]: r["gloss"] for r in db().execute("SELECT word, gloss FROM gloss WHERE text_id=?", (text_id,))}
    english = translations(text_id)
    before = sum(len(p) for p in ps[:n])
    paragraphs = []
    for i, p in enumerate(ps[n], before):
        pieces = analyze.analyse(p["text"], p.get("ruby", ()), t.get("names"), t.get("phrases"))
        for x in pieces:
            x.pop("entry", None)
            if own and "lemma" in x:
                key = f"{x['lemma']}|{x['lemmaKana']}|{x['pos']}"
                if key in own:
                    x["gloss"], x["own"] = own[key], True
        out = {"heading": p.get("heading", False), "sentences": analyze.sentences(pieces)}
        # One translation per sentence, or none at all: a shifted translation would mislead.
        if english and i < len(english) and len(english[i] or ()) == len(out["sentences"]):
            out["english"] = english[i]
        paragraphs.append(out)
    meta = {k: v for k, v in t.items() if k not in ("paragraphs", "names", "phrases")}
    return jsonify(meta | {"page": n, "pages": len(ps), "paragraphs": paragraphs, "translated": english is not None})


@app.post("/api/texts")
def add_text():
    body = str(request.json.get("text") or "")
    if not re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", body):
        abort(400, "There is no Japanese in this text.")
    if len(body) > MAX_TEXT:
        abort(400, "This text is too long.")
    parsed = aozora.parse(body)
    if not parsed["paragraphs"]:
        abort(400, "This text is empty.")
    title = str(request.json.get("title") or "").strip() or parsed["title"] or parsed["paragraphs"][0]["text"][:20]
    own = [int(m[1]) for f in os.listdir(TEXTS) if (m := re.fullmatch(r"own-(\d+)\.json", f))]
    n = max(own, default=0) + 1
    data = {"id": f"own-{n}", "order": 10000 + n, "title": title, "title_en": "", "description": "", "level": 0,
            "author": parsed["author"] or "", "source": "", "license": "", "audio": [],
            "paragraphs": parsed["paragraphs"], "chars": sum(len(p["text"]) for p in parsed["paragraphs"])}
    with open(os.path.join(TEXTS, data["id"] + ".json"), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    return jsonify(id=data["id"])


@app.delete("/api/texts/<text_id>")
def delete_text(text_id):
    load(text_id)
    if not text_id.startswith("own-"):
        abort(400, "Only texts you added can be deleted.")
    os.remove(os.path.join(TEXTS, text_id + ".json"))
    db().execute("DELETE FROM gloss WHERE text_id=?", (text_id,))
    db().commit()
    return jsonify(ok=True)


@app.post("/api/gloss")
def save_gloss():
    j = request.json
    load(j["text"])
    if (j.get("gloss") or "").strip():
        db().execute("INSERT OR REPLACE INTO gloss VALUES(?,?,?)", (j["text"], j["word"], j["gloss"].strip()[:80]))
    else:
        db().execute("DELETE FROM gloss WHERE text_id=? AND word=?", (j["text"], j["word"]))
    db().commit()
    return jsonify(ok=True)


# ------------------------------------------------------------------ lookup

@app.get("/api/lookup")
def lookup():
    q = request.args.get("q", "").strip()[:60]
    if not q:
        abort(400, "Nothing to look up.")
    found = jisho.lookup(db(), q, request.args.get("reading", ""))
    found["kanji"] = [k for ch in dict.fromkeys(q) if (k := analyze.kanji(ch))]
    return jsonify(found)


# ------------------------------------------------------------------ cards

def sync():
    """Try to hand all waiting cards to Anki."""
    cards = [dict(r) for r in db().execute("SELECT * FROM card WHERE status='waiting' ORDER BY id")]
    if not cards:
        return {"sent": 0, "errors": [], "online": None}
    try:
        done, errors = anki.send(cards, store.setting(db(), "deck", anki.DEFAULT_DECK))
    except anki.AnkiOffline:
        return {"sent": 0, "errors": [], "online": False}
    except anki.AnkiError as e:
        return {"sent": 0, "errors": [str(e)], "online": True}
    db().executemany("UPDATE card SET status='anki' WHERE id=?", [(i,) for i in done])
    db().commit()
    return {"sent": len(done), "errors": errors, "online": True}


@app.get("/api/cards")
def cards():
    return jsonify([dict(r) for r in db().execute("SELECT * FROM card ORDER BY id DESC")])


@app.post("/api/cards")
def add_card():
    j = request.json
    vals = {k: str(j.get(k) or "").strip()[:4000] for k in ("kind", "word", "reading", "meaning", "sentence", "source")}
    if vals["kind"] not in ("word", "kanji") or not vals["word"] or not vals["meaning"]:
        abort(400, "A card needs a word and a meaning.")
    old = db().execute("SELECT * FROM card WHERE kind=? AND word=? AND reading=?",
                       (vals["kind"], vals["word"], vals["reading"])).fetchone()
    if old and old["status"] != "waiting":
        return jsonify(id=old["id"], status=old["status"], existed=True)
    if old:
        db().execute("UPDATE card SET meaning=?, sentence=?, source=? WHERE id=?",
                     (vals["meaning"], vals["sentence"], vals["source"], old["id"]))
        card_id = old["id"]
    else:
        card_id = db().execute("INSERT INTO card(kind,word,reading,meaning,sentence,source,created) VALUES(?,?,?,?,?,?,?)",
                               (*vals.values(), store.now())).lastrowid
    db().commit()
    result = sync()
    status = db().execute("SELECT status FROM card WHERE id=?", (card_id,)).fetchone()["status"]
    return jsonify(id=card_id, status=status, existed=bool(old), **result)


@app.delete("/api/cards/<int:card_id>")
def delete_card(card_id):
    db().execute("DELETE FROM card WHERE id=?", (card_id,))
    db().commit()
    return jsonify(ok=True)


@app.post("/api/cards/sync")
def sync_cards():
    return jsonify(sync())


@app.get("/api/cards/export.apkg")
def export():
    rows = [dict(r) for r in db().execute("SELECT * FROM card WHERE status='waiting' ORDER BY id")]
    if not rows:
        abort(404, "No cards are waiting.")
    data = anki.package(rows, store.setting(db(), "deck", anki.DEFAULT_DECK))
    return send_file(io.BytesIO(data), as_attachment=True, download_name="japanese-reader.apkg",
                     mimetype="application/octet-stream")


@app.post("/api/cards/exported")
def mark_exported():
    db().execute("UPDATE card SET status='file' WHERE status='waiting'")
    db().commit()
    return jsonify(ok=True)


@app.get("/api/anki")
def anki_state():
    deck = store.setting(db(), "deck", anki.DEFAULT_DECK)
    try:
        return jsonify(online=True, deck=deck, decks=sorted(anki.call("deckNames")))
    except anki.AnkiError:
        return jsonify(online=False, deck=deck, decks=[])


@app.post("/api/anki")
def set_deck():
    deck = str(request.json.get("deck") or "").strip()[:100]
    if not deck:
        abort(400, "Enter a deck name.")
    store.set_setting(db(), "deck", deck)
    return jsonify(ok=True)


if __name__ == "__main__":
    if "--no-browser" not in sys.argv:
        threading.Timer(1.0, webbrowser.open, [f"http://127.0.0.1:{PORT}/"]).start()
    print(f"Japanese reader: http://127.0.0.1:{PORT}/   (Ctrl+C to stop)")
    app.run(host="127.0.0.1", port=PORT, threaded=True)
