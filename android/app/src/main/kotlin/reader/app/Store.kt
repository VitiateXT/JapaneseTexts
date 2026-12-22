package reader.app

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import reader.CardState
import reader.DictSource
import reader.ENTRY_SQL

fun <T> Cursor.all(row: (Cursor) -> T): List<T> = use { buildList { while (it.moveToNext()) add(row(it)) } }

class AndroidDict(path: String) : DictSource {
    private val db = SQLiteDatabase.openDatabase(path, null, SQLiteDatabase.OPEN_READONLY)
    override fun entries(form: String) = db.rawQuery(ENTRY_SQL, arrayOf(form)).all { it.getString(0) }
    override fun kanji(ch: String) = db.rawQuery("SELECT data FROM kanji WHERE ch=?", arrayOf(ch)).all { it.getString(0) }.firstOrNull()
}

/** The user's own data: cards and their schedule, changed glosses, settings, cached Jisho answers. */
class Store(context: Context) : SQLiteOpenHelper(context, "user.db", null, 1) {
    override fun onConfigure(db: SQLiteDatabase) = db.setForeignKeyConstraintsEnabled(true)

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE gloss(text_id TEXT, word TEXT, gloss TEXT, PRIMARY KEY(text_id, word))")
        db.execSQL("CREATE TABLE card(id INTEGER PRIMARY KEY, kind TEXT, word TEXT, reading TEXT, meaning TEXT, sentence TEXT, source TEXT, created INTEGER, UNIQUE(kind, word, reading))")
        db.execSQL("CREATE TABLE review(card_id INTEGER REFERENCES card(id) ON DELETE CASCADE, mode TEXT, due INTEGER, days REAL, ease REAL, step INTEGER, reps INTEGER, lapses INTEGER, started INTEGER, PRIMARY KEY(card_id, mode))")
        db.execSQL("CREATE TABLE setting(name TEXT PRIMARY KEY, value TEXT)")
        db.execSQL("CREATE TABLE jisho(q TEXT PRIMARY KEY, data TEXT, fetched INTEGER)")
    }

    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) = Unit

    private fun values(vararg v: Pair<String, Any?>) = ContentValues().apply {
        for ((k, x) in v) when (x) { is Long -> put(k, x); is Int -> put(k, x); is Double -> put(k, x); else -> put(k, x as String?) }
    }

    fun put(table: String, vararg v: Pair<String, Any?>) = writableDatabase.insertWithOnConflict(table, null, values(*v), SQLiteDatabase.CONFLICT_REPLACE)
    fun delete(table: String, where: String, vararg args: String) = writableDatabase.delete(table, where, args)
    fun query(sql: String, vararg args: String): Cursor = readableDatabase.rawQuery(sql, args)

    fun setting(name: String, default: String) = query("SELECT value FROM setting WHERE name=?", name).all { it.getString(0) }.firstOrNull() ?: default

    // ------------------------------------------------------------ cards
    private fun row(c: Cursor) = JSONObject().apply {
        for (i in 0 until c.columnCount) put(c.getColumnName(i), when (c.getType(i)) {
            Cursor.FIELD_TYPE_INTEGER -> c.getLong(i); Cursor.FIELD_TYPE_FLOAT -> c.getDouble(i)
            Cursor.FIELD_TYPE_NULL -> JSONObject.NULL; else -> c.getString(i)
        })
    }

    fun rows(sql: String, vararg args: String) = query(sql, *args).all(::row)

    /** Returns the card's id, or null if another card already has this word and reading. */
    fun saveCard(id: Long?, c: JSONObject): Long? {
        val v = values(*FIELDS.map { it to c.optString(it).trim().take(4000) }.toTypedArray())
        return if (id == null) {
            v.put("created", System.currentTimeMillis())
            writableDatabase.insertWithOnConflict("card", null, v, SQLiteDatabase.CONFLICT_IGNORE).takeIf { it > 0 }
        } else id.takeIf { writableDatabase.updateWithOnConflict("card", v, "id=?", arrayOf("$id"), SQLiteDatabase.CONFLICT_IGNORE) > 0 }
    }

    fun state(card: Long, mode: String): CardState? =
        query("SELECT due, days, ease, step, reps, lapses FROM review WHERE card_id=? AND mode=?", "$card", mode).all {
            CardState(it.getLong(0), it.getDouble(1), it.getDouble(2), it.getInt(3), it.getInt(4), it.getInt(5))
        }.firstOrNull()

    fun saveState(card: Long, mode: String, s: CardState?, now: Long) {
        if (s == null) { delete("review", "card_id=? AND mode=?", "$card", mode); return }
        val started = query("SELECT started FROM review WHERE card_id=? AND mode=?", "$card", mode).all { it.getLong(0) }.firstOrNull() ?: now
        put("review", "card_id" to card, "mode" to mode, "due" to s.due, "days" to s.days, "ease" to s.ease, "step" to s.step,
            "reps" to s.reps, "lapses" to s.lapses, "started" to started)
    }

    // ------------------------------------------------------------ backup
    fun export(texts: JSONArray): JSONObject = JSONObject().put("format", "yomu-backup").put("version", 1).put("texts", texts).apply {
        for (t in TABLES) put(t, JSONArray(rows("SELECT * FROM $t")))
    }

    /** Replaces everything with the backup, or changes nothing if it is not valid. */
    fun restore(o: JSONObject) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (t in TABLES.reversed()) db.delete(t, null, null)
            for (t in TABLES) {
                val known = db.rawQuery("SELECT * FROM $t LIMIT 0", null).use { it.columnNames.toSet() }
                val rows = o.getJSONArray(t)
                for (i in 0 until rows.length()) {
                    val r = rows.getJSONObject(i)
                    db.insertOrThrow(t, null, values(*r.keys().asSequence().filter { it in known }
                        .map { it to r.get(it).let { x -> if (x == JSONObject.NULL) null else x } }.toList().toTypedArray()))
                }
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    companion object {
        val FIELDS = listOf("kind", "word", "reading", "meaning", "sentence", "source")
        private val TABLES = listOf("card", "review", "gloss", "setting")
    }
}
