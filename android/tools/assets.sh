#!/bin/sh
# Collects texts, recordings and dictionaries from the PC app into the Android app's assets.
set -e
cd "$(dirname "$0")/.."
out=app/generated-assets
mkdir -p "$out/texts" "$out/translations" "$out/audio" "$out/data"
cp -u ../texts/az*.json ../texts/kc*.json "$out/texts/"
cp -u ../translations/*.json "$out/translations/"
cp -u ../audio/*.mp3 "$out/audio/"
cp -u ../data/dict.db "$out/data/dict.db"
cp -u "$(find ../.venv -name system.dic | head -1)" "$out/data/system.dic"
../.venv/bin/python tools/glosses.py "$out/data/glosses.json"
# A new stamp makes the phone unpack the dictionaries again after an update.
cat "$out/data/dict.db" "$out/data/system.dic" | sha256sum | cut -c1-16 > "$out/data/stamp.txt"
du -sh "$out"
