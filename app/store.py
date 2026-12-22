"""The reader's own data: corrected glosses, saved cards, settings, cached Jisho answers."""
import os
import sqlite3
import time

PATH = os.environ.get("READER_DB") or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "user.db")


def connect(path=None):
    db = sqlite3.connect(path or PATH, timeout=10)
    db.row_factory = sqlite3.Row
    db.executescript("""
        CREATE TABLE IF NOT EXISTS gloss(text_id TEXT, word TEXT, gloss TEXT, PRIMARY KEY(text_id, word));
        CREATE TABLE IF NOT EXISTS card(id INTEGER PRIMARY KEY, kind TEXT, word TEXT, reading TEXT, meaning TEXT,
            sentence TEXT, source TEXT, created REAL, status TEXT DEFAULT 'waiting', UNIQUE(kind, word, reading));
        CREATE TABLE IF NOT EXISTS setting(name TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS jisho(q TEXT PRIMARY KEY, data TEXT, fetched REAL);
    """)
    return db


def setting(db, name, default=None):
    row = db.execute("SELECT value FROM setting WHERE name=?", (name,)).fetchone()
    return row["value"] if row else default


def set_setting(db, name, value):
    db.execute("INSERT OR REPLACE INTO setting VALUES(?,?)", (name, value))
    db.commit()


def now():
    return time.time()
