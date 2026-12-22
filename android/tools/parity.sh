#!/bin/sh
# Checks that the phone app breaks down all library texts exactly like the PC app.
set -e
cd "$(dirname "$0")/.."
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
../.venv/bin/python tools/glosses.py "$tmp/glosses.json"
../.venv/bin/python tools/parity.py "$tmp/parity.jsonl.gz"
READER_PARITY=$tmp/parity.jsonl.gz READER_GLOSSES=$tmp/glosses.json READER_DICT=$(realpath ../data/dict.db) \
READER_SUDACHI=$(find "$(realpath ../.venv)" -name system.dic) ./gradlew :core:test --rerun -q
