package reader.app

import android.content.Context
import android.speech.tts.TextToSpeech
import com.worksap.nlp.sudachi.Config
import com.worksap.nlp.sudachi.Dictionary
import com.worksap.nlp.sudachi.DictionaryFactory
import org.json.JSONArray
import org.json.JSONObject
import reader.Analyzer
import reader.Aozora
import reader.CardState
import reader.Entry
import reader.Grade
import reader.Schedule
import reader.hira
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class ApiError(message: String) : Exception(message)

/** Answers the interface's requests. The routes mirror the PC app's server.py. Called from worker threads. */
class Backend(private val context: Context) {
    private val store = Store(context)
    private val own = File(context.filesDir, "texts").apply { mkdirs() }
    private val ready = CountDownLatch(1)
    @Volatile private var progress = 0
    @Volatile private var failure: String? = null
    private lateinit var analyzer: Analyzer
    private lateinit var dict: AndroidDict
    @Volatile private var speech: TextToSpeech? = null
    @Volatile private var canSpeak = false
    private val network = Executors.newFixedThreadPool(3)
    private val texts = HashMap<String, JSONObject>()

    init {
        Thread({
            try { prepare() } catch (e: Throwable) { failure = "The dictionaries could not be prepared: ${e.message}" }
            ready.countDown()
        }, "prepare").start()
        val t = TextToSpeech(context) { status ->
            if (status == TextToSpeech.SUCCESS) speech?.let { canSpeak = it.setLanguage(Locale.JAPAN) >= TextToSpeech.LANG_AVAILABLE }
        }
        speech = t
    }

    // ------------------------------------------------------------ dictionaries
    private fun asset(path: String) = context.assets.open(path).bufferedReader().use { it.readText() }

    /** The dictionaries need real files, so unpack them once after an install or update. */
    private fun prepare() {
        val dir = File(context.noBackupFilesDir, "data").apply { mkdirs() }
        val stamp = asset("data/stamp.txt").trim()
        val mark = File(dir, "stamp.txt")
        if (!mark.exists() || mark.readText() != stamp) {
            mark.delete()
            var done = 0L
            for (name in DATA) {
                val tmp = File(dir, "$name.tmp")
                context.assets.open("data/$name").use { input ->
                    tmp.outputStream().use { out ->
                        val buf = ByteArray(1 shl 18)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            done += n
                            progress = (done * 100 / DATA_BYTES).toInt().coerceAtMost(99)
                        }
                    }
                }
                if (!tmp.renameTo(File(dir, name))) throw IOException("cannot write $name")
            }
            mark.writeText(stamp)
        }
        dict = AndroidDict(File(dir, "dict.db").path)
        val sudachi: Dictionary = DictionaryFactory().create(Config.defaultConfig().systemDictionary(File(dir, "system.dic").toPath()))
        analyzer = Analyzer(sudachi.create(), dict, JSONObject(asset("data/glosses.json")))
        progress = 100
    }

    private fun <T> analysing(block: (Analyzer) -> T): T {
        ready.await()
        failure?.let { throw ApiError(it) }
        return synchronized(analyzer) { block(analyzer) }
    }

    // ------------------------------------------------------------ routing
    fun handle(method: String, url: String, body: JSONObject?): Any {
        val path = url.substringBefore('?').removePrefix("/api/").split('/').map { URLDecoder.decode(it, "UTF-8") }
        val query = url.substringAfter('?', "").split('&').filter { '=' in it }
            .associate { it.substringBefore('=') to URLDecoder.decode(it.substringAfter('='), "UTF-8") }
        val id = path.getOrNull(1)
        return when ("$method ${path[0]}") {
            "GET status" -> JSONObject().put("progress", progress).put("error", failure ?: "").put("speech", canSpeak)
            "GET texts" -> if (id == null) library() else page(id, query["page"]?.toIntOrNull() ?: 0)
            "POST texts" -> addText(body!!)
            "DELETE texts" -> deleteText(id!!)
            "POST gloss" -> saveGloss(body!!)
            "GET lookup" -> lookup(query["q"].orEmpty().trim().take(60), query["reading"].orEmpty())
            "GET cards" -> JSONArray(store.rows("SELECT * FROM card ORDER BY id DESC"))
            "POST cards" -> saveCard(id?.toLong(), body!!)
            "DELETE cards" -> ok { store.delete("card", "id=?", id!!) }
            "GET study" -> study(System.currentTimeMillis())
            "POST study" -> if (id == "undo") undo(body!!) else answer(body!!, System.currentTimeMillis())
            "POST settings" -> ok { body!!.keys().forEach { store.put("setting", "name" to it, "value" to body.getString(it)) } }
            "POST say" -> ok { say(body!!.getString("text")) }
            else -> throw ApiError("Unknown request $method $url")
        }
    }

    private inline fun ok(block: () -> Unit): JSONObject { block(); return JSONObject().put("ok", true) }

    // ------------------------------------------------------------ texts
    private fun load(id: String): JSONObject {
        if (!Regex("[a-z0-9-]+").matches(id)) throw ApiError("No such text.")
        return synchronized(texts) {
            texts.getOrPut(id) {
                val f = File(own, "$id.json")
                try { JSONObject(if (id.startsWith("own-")) f.readText() else asset("texts/$id.json")) } catch (e: IOException) { throw ApiError("No such text.") }
            }
        }
    }

    private fun pages(t: JSONObject): List<List<JSONObject>> {
        val out = mutableListOf<List<JSONObject>>()
        var cur = mutableListOf<JSONObject>()
        var size = 0
        val ps = t.getJSONArray("paragraphs")
        for (i in 0 until ps.length()) {
            val p = ps.getJSONObject(i)
            val n = p.getString("text").length
            if (cur.isNotEmpty() && size + n > PAGE_CHARS) { out += cur; cur = mutableListOf(); size = 0 }
            cur += p
            size += n
        }
        if (cur.isNotEmpty()) out += cur
        return out
    }

    private fun meta(t: JSONObject, pages: Int) = JSONObject().apply {
        for (k in t.keys()) if (k !in setOf("paragraphs", "names", "phrases")) put(k, t.get(k))
        put("pages", pages)
    }

    private fun library(): JSONArray {
        val ids = context.assets.list("texts")!!.toList() + (own.list()?.toList() ?: emptyList())
        return JSONArray(ids.filter { it.endsWith(".json") }.map { load(it.removeSuffix(".json")).let { t -> meta(t, pages(t).size) } }.sortedBy { it.getInt("order") })
    }

    private fun page(id: String, wanted: Int): JSONObject {
        val t = load(id)
        val all = pages(t)
        val n = wanted.coerceIn(0, all.size - 1)
        val names = t.optJSONObject("names")?.let { o -> o.keys().asSequence().associateWith { o.getString(it) } } ?: emptyMap()
        val phrases = Analyzer.phraseMap(t.optJSONObject("phrases"))
        val english = translations(id)
        val changed = store.query("SELECT word, gloss FROM gloss WHERE text_id=?", id).all { it.getString(0) to it.getString(1) }.toMap()
        val paragraphs = JSONArray()
        val before = all.take(n).sumOf { it.size }
        for ((i, p) in all[n].withIndex()) {
            val ruby = p.optJSONArray("ruby")?.let { r -> List(r.length()) { i -> r.getJSONArray(i).let { Analyzer.Ruby(it.getInt(0), it.getInt(1), it.getString(2)) } } } ?: emptyList()
            val pieces = analysing { it.analyse(p.getString("text"), ruby, names, phrases) }
            for (x in pieces) if (x.has("lemma"))
                changed["${x.getString("lemma")}|${x.getString("lemmaKana")}|${x.getString("pos")}"]?.let { x.put("gloss", it).put("own", true) }
            val sentences = Analyzer.sentences(pieces)
            val out = JSONObject().put("heading", p.optBoolean("heading")).put("sentences", sentences)
            // One translation per sentence, or none at all: a shifted translation would mislead.
            english?.optJSONArray(before + i)?.takeIf { it.length() == sentences.length() }?.let { out.put("english", it) }
            paragraphs.put(out)
        }
        return meta(t, all.size).put("page", n).put("paragraphs", paragraphs).put("translated", english != null)
    }

    /** For each paragraph the English of each sentence (null where there is nothing to translate). Texts the user added have none. */
    private fun translations(id: String): JSONArray? =
        if (id.startsWith("own-")) null else try { JSONArray(asset("translations/$id.json")) } catch (e: IOException) { null }

    private fun addText(b: JSONObject): JSONObject {
        val text = b.optString("text")
        if (!Regex("[\u3040-\u30ff\u4e00-\u9fff]").containsMatchIn(text)) throw ApiError("There is no Japanese in this text.")
        if (text.length > 2_000_000) throw ApiError("This text is too long.")
        val r = Aozora.parse(text)
        if (r.paragraphs.length() == 0) throw ApiError("This text is empty.")
        val n = (own.list()?.mapNotNull { Regex("own-(\\d+)\\.json").matchEntire(it)?.groupValues?.get(1)?.toInt() }?.maxOrNull() ?: 0) + 1
        val title = b.optString("title").trim().ifEmpty { r.title ?: r.paragraphs.getJSONObject(0).getString("text").take(20) }
        writeOwn(JSONObject().put("id", "own-$n").put("order", 10000 + n).put("title", title).put("title_en", "").put("description", "").put("level", 0)
            .put("author", r.author ?: "").put("source", "").put("license", "").put("audio", JSONArray()).put("paragraphs", r.paragraphs).put("chars", r.chars))
        return JSONObject().put("id", "own-$n")
    }

    private fun writeOwn(t: JSONObject) = File(own, "${t.getString("id")}.json").writeText(t.toString())

    private fun deleteText(id: String): JSONObject {
        if (!id.startsWith("own-")) throw ApiError("Only texts you added can be deleted.")
        load(id)
        return ok { File(own, "$id.json").delete(); synchronized(texts) { texts.remove(id) }; store.delete("gloss", "text_id=?", id) }
    }

    private fun saveGloss(b: JSONObject) = ok {
        val text = b.getString("text"); val word = b.getString("word"); val g = b.optString("gloss").trim().take(80)
        if (g.isEmpty()) store.delete("gloss", "text_id=? AND word=?", text, word)
        else store.put("gloss", "text_id" to text, "word" to word, "gloss" to g)
    }

    // ------------------------------------------------------------ lookup
    private fun lookup(q: String, reading: String): JSONObject {
        if (q.isEmpty()) throw ApiError("Nothing to look up.")
        var source = "jisho"
        val now = System.currentTimeMillis()
        val cached = store.query("SELECT data FROM jisho WHERE q=? AND fetched>?", q, "${now - CACHE_MS}").all { it.getString(0) }.firstOrNull()
        val results = if (cached != null) JSONArray(cached) else try {
            // Jisho is sometimes slow: stop waiting after a while, but still keep the answer for next time.
            network.submit(Callable { fetch(q).also { store.put("jisho", "q" to q, "data" to it.toString(), "fetched" to now) } }).get(4, TimeUnit.SECONDS)
        } catch (e: Exception) { source = "local"; local(q) }
        val list = List(results.length()) { results.getJSONObject(it) }.sortedBy { r ->
            val forms = r.getJSONArray("forms").let { f -> List(f.length()) { f.getJSONObject(it) } }
            val exact = forms.any { it.getString("word") == q || it.getString("reading") == q }
            val read = reading.isEmpty() || forms.any { hira(it.getString("reading")) == reading }
            (if (exact && read) 0 else 4) + (if (forms.any { it.getString("word") == q }) 0 else 2) + (if (r.getBoolean("common")) 0 else 1)
        }.take(8)
        ready.await(); failure?.let { throw ApiError(it) }
        val kanji = q.codePoints().distinct().toArray().toList().mapNotNull { dict.kanji(String(Character.toChars(it))) }.map { JSONObject(it) }
        return JSONObject().put("source", source).put("results", JSONArray(list)).put("kanji", JSONArray(kanji))
    }

    private fun fetch(q: String): JSONArray {
        val c = URL("https://jisho.org/api/v1/search/words?keyword=" + URLEncoder.encode(q, "UTF-8")).openConnection() as HttpURLConnection
        c.connectTimeout = 5000; c.readTimeout = 7000
        c.setRequestProperty("User-Agent", "Mozilla/5.0 (local reader)")
        val data = try { JSONObject(c.inputStream.bufferedReader().use { it.readText() }).getJSONArray("data") } finally { c.disconnect() }
        val out = JSONArray()
        for (i in 0 until minOf(data.length(), 12)) {
            val d = data.getJSONObject(i)
            val forms = d.getJSONArray("japanese").map { j -> form(j.optString("word").ifEmpty { j.optString("reading") }, j.optString("reading")) }
            val senses = d.getJSONArray("senses").map { it }.filter { "Wikipedia definition" !in it.getJSONArray("parts_of_speech").toString() }.map { s ->
                val tags = JSONArray(s.getJSONArray("tags").toString())
                s.getJSONArray("info").let { info -> for (k in 0 until info.length()) tags.put(info.get(k)) }
                JSONObject().put("pos", s.getJSONArray("parts_of_speech")).put("defs", s.getJSONArray("english_definitions")).put("tags", tags)
            }
            val jlpt = d.optJSONArray("jlpt")?.let { a -> List(a.length()) { a.getString(it).removePrefix("jlpt-").uppercase() } } ?: emptyList()
            if (forms.isNotEmpty() && senses.isNotEmpty())
                out.put(JSONObject().put("forms", JSONArray(forms)).put("senses", JSONArray(senses)).put("common", d.optBoolean("is_common")).put("jlpt", JSONArray(jlpt)))
        }
        return out
    }

    private fun <T> JSONArray.map(f: (JSONObject) -> T) = List(length()) { f(getJSONObject(it)) }
    private fun form(word: String, reading: String) = JSONObject().put("word", word).put("reading", reading)

    private fun local(q: String): JSONArray = JSONArray(analysing { it.entries(q) }.take(8).map { e: Entry ->
        val words = e.kanji.filter { !it.rare }.ifEmpty { e.kanji }.ifEmpty { e.kana }
        JSONObject().put("forms", JSONArray(words.map { form(it.text, e.kana[0].text) })).put("jlpt", JSONArray()).put("common", e.pri > 0)
            .put("senses", JSONArray(e.senses.map { s -> JSONObject().put("pos", JSONArray(s.pos)).put("defs", JSONArray(s.gloss))
                .put("tags", JSONArray(s.misc.map { if (it == "uk") "Usually written using kana alone" else it })) }))
    })

    // ------------------------------------------------------------ cards
    private fun saveCard(id: Long?, b: JSONObject): JSONObject {
        if (b.optString("word").isBlank() || b.optString("meaning").isBlank() || b.optString("kind") !in setOf("word", "kanji"))
            throw ApiError("A card needs a word and a meaning.")
        val saved = store.saveCard(id, b)
        if (saved == null && id != null) throw ApiError("Another card already has this word and reading.")
        return JSONObject().put("id", saved ?: 0).put("existed", saved == null)
    }

    /** Everything a study session needs: due cards first, then today's new ones, for both modes. */
    private fun study(now: Long): JSONObject {
        val out = JSONObject().put("newPerDay", store.setting("newPerDay", "20").toInt())
        val zone = java.time.ZoneId.systemDefault()
        for (mode in MODES) {
            val today = Schedule.dayStart(now, 0, zone)
            val started = store.query("SELECT count(*) FROM review WHERE mode=? AND started>=?", mode, "$today").all { it.getInt(0) }[0]
            val room = maxOf(0, out.getInt("newPerDay") - started)
            // Cards still in their short steps stay in the session even if they are a few minutes away.
            val due = store.rows("SELECT c.* FROM card c JOIN review r ON r.card_id=c.id AND r.mode=? WHERE r.due<=? ORDER BY r.due", mode, "${now + AHEAD_MS}")
            val fresh = store.rows("SELECT * FROM card WHERE id NOT IN (SELECT card_id FROM review WHERE mode=?) ORDER BY id", mode)
            val next = store.query("SELECT min(due) FROM review WHERE mode=? AND due>?", mode, "${now + AHEAD_MS}").all { if (it.isNull(0)) 0L else it.getLong(0) }[0]
            for (c in due + fresh.take(room)) c.put("choices", choices(c.getLong("id"), mode, now))
            out.put(mode, JSONObject().put("due", JSONArray(due)).put("fresh", JSONArray(fresh.take(room))).put("waiting", maxOf(0, fresh.size - room)).put("next", next))
        }
        return out
    }

    private fun choices(card: Long, mode: String, now: Long): JSONArray {
        val s = store.state(card, mode) ?: CardState()
        return JSONArray(Grade.entries.map { Schedule.label(now, Schedule.answer(s, it, now)) })
    }

    private fun answer(b: JSONObject, now: Long): JSONObject {
        val card = b.getLong("card"); val mode = b.getString("mode")
        if (mode !in MODES) throw ApiError("Unknown mode.")
        val before = store.state(card, mode)
        val after = Schedule.answer(before ?: CardState(), Grade.entries[b.getInt("grade")], now)
        store.saveState(card, mode, after, now)
        return JSONObject().put("again", after.step >= 0).put("choices", choices(card, mode, now)).put("before", before?.let(::pack) ?: JSONObject.NULL)
    }

    private fun pack(s: CardState) = JSONObject().put("due", s.due).put("days", s.days).put("ease", s.ease).put("step", s.step).put("reps", s.reps).put("lapses", s.lapses)

    private fun undo(b: JSONObject): JSONObject {
        val o = b.optJSONObject("before")
        val s = o?.let { CardState(it.getLong("due"), it.getDouble("days"), it.getDouble("ease"), it.getInt("step"), it.getInt("reps"), it.getInt("lapses")) }
        val card = b.getLong("card"); val mode = b.getString("mode"); val now = System.currentTimeMillis()
        store.saveState(card, mode, s, now)
        return JSONObject().put("choices", choices(card, mode, now))
    }

    // ------------------------------------------------------------ speech, backup
    private fun say(text: String) {
        if (!canSpeak) throw ApiError("No Japanese voice is installed on this phone.")
        speech?.setSpeechRate(0.8f)
        speech?.speak(text.take(500), TextToSpeech.QUEUE_FLUSH, null, "say")
    }

    fun hush() { speech?.stop() }

    fun backup(): String = store.export(JSONArray((own.listFiles() ?: emptyArray()).filter { it.name.endsWith(".json") }.map { JSONObject(it.readText()) })).toString()

    /** Front and back, tab-separated: Anki and AnkiDroid import this into their basic note type. */
    fun ankiFile(): String = "#separator:tab\n#html:true\n#tags:yomu\n#columns:Front\tBack\n" +
        store.rows("SELECT * FROM card ORDER BY id").joinToString("") { c ->
            val t = { k: String -> android.text.TextUtils.htmlEncode(c.getString(k)).replace("\t", " ").replace("\n", "<br>").replace("【", "<b>").replace("】", "</b>") }
            val back = listOf("reading", "meaning", "sentence").map(t).filter { it.isNotEmpty() }.joinToString("<br><br>")
            "${t("word").replace("#", "&#35;")}\t$back\n"
        }

    fun restore(json: String): Int {
        val o = try { JSONObject(json) } catch (e: Exception) { throw ApiError("This is not a backup file of this app.") }
        if (o.optString("format") != "yomu-backup") throw ApiError("This is not a backup file of this app.")
        val list = o.getJSONArray("texts")
        val own2 = List(list.length()) { list.getJSONObject(it) }
        if (own2.any { !Regex("own-\\d+").matches(it.optString("id")) || !it.has("paragraphs") }) throw ApiError("The backup file is damaged.")
        try { store.restore(o) } catch (e: Exception) { throw ApiError("The backup file is damaged. Nothing was changed.") }
        own.listFiles()?.forEach { it.delete() }
        synchronized(texts) { texts.keys.removeAll { it.startsWith("own-") } }
        own2.forEach(::writeOwn)
        return o.getJSONArray("card").length()
    }

    companion object {
        private const val PAGE_CHARS = 700
        private const val CACHE_MS = 60L * 24 * 3600 * 1000
        private const val AHEAD_MS = 20L * 60 * 1000
        private const val DATA_BYTES = 292_500_000L
        private val DATA = listOf("dict.db", "system.dic")
        private val MODES = listOf("read", "write")
    }
}
