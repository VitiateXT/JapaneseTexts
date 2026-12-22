"""Send cards to Anki through the AnkiConnect add-on, or write an .apkg file to import."""
import html
import json
import os
import tempfile
import urllib.error
import urllib.parse
import urllib.request

import genanki

URL = os.environ.get("ANKICONNECT_URL", "http://127.0.0.1:8765")
MODEL = "Japanese Reader"
DEFAULT_DECK = "Japanese Reader"
FIELDS = ["Key", "Word", "Reading", "Meaning", "Sentence", "Source", "Link"]
FRONT = '<div class="word" lang="ja">{{Word}}</div>{{#Sentence}}<div class="sentence" lang="ja">{{Sentence}}</div>{{/Sentence}}'
BACK = ('{{FrontSide}}<hr id="answer"><div class="reading" lang="ja">{{Reading}}</div><div class="meaning">{{Meaning}}</div>'
        '<div class="source">{{Source}} · <a href="{{Link}}">Jisho</a></div>')
CSS = """.card { font-family: "Noto Sans CJK JP", "Hiragino Sans", "Yu Gothic", sans-serif; font-size: 20px; text-align: center; }
.word { font-size: 52px; line-height: 1.3; }
.sentence { margin-top: 14px; font-size: 22px; }
.sentence b { color: #c2412d; }
.reading { font-size: 28px; }
.meaning { margin: 12px auto; max-width: 34em; }
.source { font-size: 13px; opacity: .65; }"""


class AnkiError(Exception):
    pass


class AnkiOffline(AnkiError):
    pass


def call(action, **params):
    body = json.dumps({"action": action, "version": 6, "params": params}).encode()
    try:
        with urllib.request.urlopen(urllib.request.Request(URL, body, {"Content-Type": "application/json"}), timeout=6) as r:
            answer = json.load(r)
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise AnkiOffline(str(e)) from e
    if answer.get("error"):
        raise AnkiError(answer["error"])
    return answer["result"]


def fields(card):
    esc = lambda s: html.escape(s or "").replace("\n", "<br>")
    # The sentence marks the word with 【 】 so it can be shown in bold.
    sentence = esc(card["sentence"]).replace("【", "<b>").replace("】", "</b>")
    q = card["word"] + (" #kanji" if card["kind"] == "kanji" else "")
    return {"Key": esc(f"{card['kind']}: {card['word']} [{card['reading']}]"), "Word": esc(card["word"]),
            "Reading": esc(card["reading"]), "Meaning": esc(card["meaning"]), "Sentence": sentence,
            "Source": esc(card["source"]), "Link": "https://jisho.org/search/" + urllib.parse.quote(q)}


def send(cards, deck):
    """Add cards; returns the ids that are now in Anki. Raises AnkiOffline if Anki is not there."""
    if MODEL not in call("modelNames"):
        call("createModel", modelName=MODEL, inOrderFields=FIELDS, css=CSS, isCloze=False,
             cardTemplates=[{"Name": "Recognise", "Front": FRONT, "Back": BACK}])
    call("createDeck", deck=deck)
    done, errors = [], []
    for c in cards:
        note = {"deckName": deck, "modelName": MODEL, "fields": fields(c), "tags": ["japanese-reader", c["kind"]],
                "options": {"allowDuplicate": False}}
        try:
            call("addNote", note=note)
            done.append(c["id"])
        except AnkiOffline:
            raise
        except AnkiError as e:
            if "duplicate" in str(e):
                done.append(c["id"])  # already there from an earlier attempt
            else:
                errors.append(f"{c['word']}: {e}")
    return done, errors


def package(cards, deck):
    model = genanki.Model(1607392811, MODEL, fields=[{"name": f} for f in FIELDS],
                          templates=[{"name": "Recognise", "qfmt": FRONT, "afmt": BACK}], css=CSS)
    d = genanki.Deck(2059400210, deck)
    for c in cards:
        f = fields(c)
        d.add_note(genanki.Note(model=model, fields=[f[x] for x in FIELDS], guid=genanki.guid_for(f["Key"]),
                                tags=["japanese-reader", c["kind"]]))
    fd, path = tempfile.mkstemp(suffix=".apkg")
    os.close(fd)
    try:
        genanki.Package(d).write_to_file(path)
        with open(path, "rb") as fh:
            return fh.read()
    finally:
        os.unlink(path)
