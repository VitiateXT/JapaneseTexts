#!/bin/sh
# Starts the reader and opens it in the browser. Stop with Ctrl+C.
cd "$(dirname "$0")" || exit 1
if [ ! -x .venv/bin/python ]; then
    python3 -m venv .venv && .venv/bin/pip install -q -r requirements.txt || exit 1
fi
if [ ! -f data/dict.db ]; then
    echo "Downloading the dictionaries (about 12 MB)…"
    tmp=$(mktemp -d) &&
    curl -fsSL https://www.edrdg.org/pub/Nihongo/JMdict_e.gz -o "$tmp/j.gz" &&
    curl -fsSL https://www.edrdg.org/pub/Nihongo/kanjidic2.xml.gz -o "$tmp/k.gz" &&
    .venv/bin/python app/dictdb.py "$tmp/j.gz" "$tmp/k.gz" || exit 1
    rm -rf "$tmp"
fi
exec .venv/bin/python app/server.py "$@"
