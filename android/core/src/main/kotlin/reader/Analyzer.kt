package reader

import com.worksap.nlp.sudachi.Tokenizer
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.min

const val ENTRY_SQL = "SELECT e.data FROM form f JOIN entry e ON e.id=f.id WHERE f.form=? GROUP BY e.id ORDER BY max(f.pri) DESC, e.id LIMIT 60"

/** Dictionary access; Android and the tests each bring their own SQLite. */
interface DictSource {
    fun entries(form: String): List<String>
    fun kanji(ch: String): String?
}

class Form(val text: String, val pri: Int, val rare: Boolean)
class Sense(val pos: List<String>, val misc: List<String>, val gloss: List<String>)
class Entry(val id: Int, val kanji: List<Form>, val kana: List<Form>, val senses: List<Sense>) {
    val pri = (kanji + kana).maxOfOrNull { it.pri } ?: 0
}

private fun JSONArray.strings() = List(length()) { getString(it) }
private fun JSONArray.objects() = List(length()) { getJSONObject(it) }

fun hira(s: String) = buildString { for (c in s) append(if (c in 'ァ'..'ヶ') c - 0x60 else c) }

/**
 * Splits Japanese text into clickable pieces with a reading and a literal gloss.
 * A port of app/analyze.py; ParityTest keeps both in step. Not thread-safe.
 */
class Analyzer(private val tokenizer: Tokenizer, private val dict: DictSource, glosses: JSONObject) {
    private class Lru<K, V>(private val limit: Int) : LinkedHashMap<K, V>(256, .75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>) = size > limit
    }

    /** One piece of furigana: text and, if it has one, its reading. */
    class Furi(val text: String, val reading: String?)

    private data class Token(
        var s: String, var a: Int, var b: Int, var lemma: String, var norm: String, var kana: String,
        var pos: String, var sub: String, var sub2: String, var form: String,
        var ruby: Boolean = false, var helper: Boolean = false, var furi: List<Furi> = emptyList(),
        var gloss: String? = null,
    )

    class Ruby(val start: Int, val end: Int, val reading: String)
    private class Gloss(val text: String, val note: String? = null, val entry: Entry? = null)

    // ------------------------------------------------------------ word lists
    private fun pairs(o: JSONObject) = o.keys().asSequence().associateWith { k -> o.getJSONArray(k).let { Gloss(it.getString(0), it.getString(1)) } }
    private fun texts(o: JSONObject) = o.keys().asSequence().associateWith { o.getString(it) }
    private val particles = pairs(glosses.getJSONObject("particles"))
    private val auxiliaries = pairs(glosses.getJSONObject("auxiliaries"))
    private val auxSurface = pairs(glosses.getJSONObject("auxSurface"))
    private val helpers = pairs(glosses.getJSONObject("helpers"))
    private val words = texts(glosses.getJSONObject("words"))
    private val fixed = pairs(glosses.getJSONObject("fixed"))
    private val openers = pairs(glosses.getJSONObject("openers"))
    private val phrases = phraseMap(glosses.getJSONObject("phrases"))
    private val counters = texts(glosses.getJSONObject("counters"))
    private val weekdays = texts(glosses.getJSONObject("weekdays"))
    private val quoting = glosses.getJSONArray("quoting").strings().toSet()
    private val finders = Lru<Map<String, List<String>>, PhraseFinder>(4)

    /** Finds the text's own phrases and the general ones; one regex group per phrase. "花が{さい}た" means さい, but only between 花が and た. */
    private inner class PhraseFinder(own: Map<String, List<String>>) {
        // Longest first. JSON objects have no order on Android, so equally long ones are sorted to match the PC.
        val found = (own.entries + phrases.entries.filter { it.key !in own }).sortedWith(compareBy({ -it.key.length }, { it.key }))
        val regex = Regex(found.joinToString("|") { (key) ->
            val word = key.substringAfter('{').substringBefore('}')
            val before = if ('{' in key) key.substringBefore('{') else ""
            val after = key.substringAfter('}', "")
            (if (before.isEmpty()) "" else "(?<=${Regex.escape(before)})") + "(${Regex.escape(word)})" + (if (after.isEmpty()) "" else "(?=${Regex.escape(after)})")
        })

        fun tokens(text: String) = regex.findAll(text).map { m ->
            val p = found[(1 until m.groups.size).first { m.groups[it] != null } - 1].value
            val lemma = p.getOrNull(3) ?: m.value
            Token(m.value, m.range.first, m.range.last + 1, lemma, lemma, p[0], p[1], "phrase", "*", "*", gloss = p[2])
        }.toList()
    }

    // ------------------------------------------------------------ dictionary
    private val entryCache = Lru<String, List<Entry>>(20000)
    private val bestCache = Lru<List<Any?>, Array<Entry?>>(20000)
    private val readingCache = Lru<String, String>(20000)

    fun entries(form: String): List<Entry> = entryCache.getOrPut(form) { dict.entries(form).map(::parse) }

    private fun parse(json: String): Entry {
        val o = JSONObject(json)
        val forms = { k: String -> o.getJSONArray(k).objects().map { Form(it.getString("t"), it.getInt("p"), it.getBoolean("rare")) } }
        return Entry(o.getInt("id"), forms("k"), forms("r"), o.getJSONArray("s").objects().map {
            Sense(it.getJSONArray("pos").strings(), it.getJSONArray("misc").strings(), it.getJSONArray("gloss").strings())
        })
    }

    private fun posOk(s: Sense, pos: String) = (POS[pos] ?: emptyList()).any { w ->
        s.pos.any { p -> p == w || (w == "v" && p.startsWith("v") && p != "vs") || p.startsWith("$w-") }
    }

    private fun score(e: Entry, forms: List<String>, reading: String?, pos: String): Double {
        var score = 0.0
        val first = e.kanji.lastOrNull { it.text == forms[0] } ?: e.kana.lastOrNull { it.text == forms[0] }
        if (first != null) score += 12
        if (first?.rare == true) score -= 10
        if (!reading.isNullOrEmpty()) score += if (e.kana.any { hira(it.text) == hira(reading) }) 25 else -15
        if (e.senses.any { posOk(it, pos) }) score += 20
        if (e.senses.isNotEmpty() && posOk(e.senses[0], pos)) score += 6
        if (!KANJI.containsMatchIn(forms[0])) {
            if (e.kanji.isEmpty() || e.senses.any { "uk" in it.misc }) score += 10
            if (forms.size > 1 && e.kanji.any { it.text == forms[1] }) score += 20
            if (pos == "副詞" && e.senses.any { "on-mim" in it.misc }) score += 10
        }
        if (e.senses.isNotEmpty() && e.senses[0].misc.any { it == "arch" || it == "obs" || it == "rare" }) score -= 12
        return score + e.pri * 0.6
    }

    private fun best(forms: List<String>, reading: String?, pos: String): Entry? =
        bestCache.getOrPut(listOf(forms, reading, pos)) {
            val found = LinkedHashMap<Int, Entry>()
            for (f in forms) for (e in entries(f)) found[e.id] = e
            arrayOf(found.values.maxByOrNull { score(it, forms, reading, pos) })
        }[0]

    private fun shortGloss(e: Entry, pos: String): String {
        var senses = e.senses.filter { posOk(it, pos) }.ifEmpty { e.senses }
        senses = senses.filter { s -> s.misc.none { it == "arch" || it == "obs" } }.ifEmpty { senses }
        for (raw in senses[0].gloss) {
            var g = raw
            while (INNER_PAREN.containsMatchIn(g)) g = g.replace(INNER_PAREN_SPACE, "").trim()
            g = g.replace(ARTICLE, "")
            if (g.isNotEmpty()) return if (g.length <= 26) g else g.split(SPACES).filter { it.isNotEmpty() }.take(4).joinToString(" ")
        }
        return senses[0].gloss.firstOrNull() ?: ""
    }

    // ------------------------------------------------------------ readings
    private fun align(surface: String, reading: String): List<Furi> {
        // The tokenizer can't read Latin names either
        if (LATIN_WORD.matches(surface) && surface.lowercase() == reading.lowercase()) return listOf(Furi(surface, null))
        if (!KANJI.containsMatchIn(surface) && !LATIN.containsMatchIn(surface)) return listOf(Furi(surface, null))
        val parts = KANA_RUNS.findAll(surface).map { it.value }.toList()
        val pattern = parts.joinToString("") { if (it[0] in '\u3040'..'\u30ff') Regex.escape(hira(it)) else "(.+?)" }
        val m = Regex(pattern).matchEntire(hira(reading)) ?: return listOf(Furi(surface, hira(reading)))
        var g = 1
        return parts.map { if (it[0] in '\u3040'..'\u30ff') Furi(it, null) else Furi(it, m.groupValues[g++]) }
    }

    private fun plain(f: List<Furi>) = f.joinToString("") { hira(if (it.reading.isNullOrEmpty()) it.text else it.reading) }

    private fun guessReading(word: String): String = readingCache.getOrPut(word) {
        hira(tokenizer.tokenize(Tokenizer.SplitMode.C, word).joinToString("") { it.readingForm() })
    }

    private fun dictReading(t: Token): String {
        if (t.lemma == t.s) return plain(t.furi)
        if (t.lemma.endsWith("来る")) return guessReading(t.lemma)
        if (t.lemma == "言う" || t.lemma == "云う") return "いう"
        val f = t.furi[0]
        if (t.ruby && !f.reading.isNullOrEmpty() && t.lemma.startsWith(f.text)) {
            val rest = t.lemma.substring(f.text.length)
            if (!KANJI.containsMatchIn(rest)) return hira(f.reading) + hira(rest)
        }
        return guessReading(t.lemma)
    }

    // ------------------------------------------------------------ tokens
    private fun rawTokens(text: String, own: Map<String, List<String>>): MutableList<Token> {
        fun cut(from: Int, to: Int) = tokenizer.tokenize(Tokenizer.SplitMode.B, text.substring(from, to)).map { m ->
            val p = m.partOfSpeech()
            Token(m.surface(), from + m.begin(), from + m.end(), m.dictionaryForm(), m.normalizedForm(), hira(m.readingForm()), p[0], p[1], p[2], p[5])
        }
        val whole = cut(0, text.length)
        val found = finders.getOrPut(own) { PhraseFinder(own) }.tokens(text)
        if (found.isEmpty()) return whole.toMutableList()
        // Keep the words the phrases don't touch, and cut again only what is left of those they do.
        val out = mutableListOf<Token>()
        var start = 0
        for (p in found + null) {
            val end = p?.a ?: text.length
            val keep = whole.filter { start <= it.a && it.b <= end }
            val first = keep.firstOrNull()?.a ?: end
            val last = keep.lastOrNull()?.b ?: end
            if (start < first) out += cut(start, first)
            out += keep
            if (last < end) out += cut(last, end)
            if (p != null) { out += p; start = p.b }
        }
        return out
    }

    private fun join(ts: List<Token>): Token {
        val last = ts.last()
        val lemma = ts.dropLast(1).joinToString("") { it.s } + last.lemma
        return ts[0].copy(s = ts.joinToString("") { it.s }, b = last.b, lemma = lemma, norm = lemma,
            kana = ts.joinToString("") { it.kana }, pos = last.pos, sub = if (last.sub == "phrase") "*" else last.sub, sub2 = last.sub2, form = last.form, gloss = null)
    }

    private fun mergeDictionaryWords(ts: List<Token>): MutableList<Token> {
        val out = mutableListOf<Token>()
        var i = 0
        while (i < ts.size) {
            val opening = i == 0 || ts[i - 1].pos == "補助記号" || ts[i - 1].pos == "空白"
            var joined: Token? = null
            var n = min(5, ts.size - i)
            while (n > 1) {
                joined = tryJoin(ts.subList(i, i + n), opening)
                if (joined != null) break
                n--
            }
            out += joined ?: ts[i]
            i += if (joined != null) n else 1
        }
        return out
    }

    private fun tryJoin(run: List<Token>, opening: Boolean): Token? {
        val text = run.joinToString("") { it.s }
        val first = run[0]
        val last = run.last()
        if ((text in fixed && first.pos == "助詞") || (opening && text in openers))
            return join(run).copy(pos = if (text in fixed) "助詞" else "接続詞", sub = "fixed", lemma = text, norm = text)
        if (run.size == 2 && (last.s == "つ" || last.s == "人") && NUMBER.matches(first.s) && entries(text).isNotEmpty())
            return join(run).copy(pos = "名詞", kana = hira(entries(text)[0].kana[0].text))
        if (run.size == 2 && first.pos == "副詞" && last.s == "と" && entries(text).isNotEmpty())
            return join(run).copy(pos = "副詞", sub = "一般", lemma = text, norm = text)
        if (run.any { it.pos !in CONTENT || it.sub == "phrase" || it.sub == "数詞" }) return null
        if (first.pos in setOf("動詞", "形容詞") && last.pos !in setOf("動詞", "形容詞", "名詞", "接尾辞")) return null
        if (first.pos in setOf("連体詞", "接続詞", "感動詞") || last.lemma in setOf("する", "なる", "ある", "いる")) return null
        val lemma = run.dropLast(1).joinToString("") { it.s } + last.lemma
        if (lemma.length < 2) return null
        val reading = hira(run.dropLast(1).joinToString("") { it.kana } + guessReading(last.lemma))
        val pos = if (last.pos != "接尾辞") last.pos else
            mapOf("動詞的" to "動詞", "形容詞的" to "形容詞", "形状詞的" to "形状詞")[last.sub] ?: "名詞"
        val kana = !KANJI.containsMatchIn(lemma)
        val hit = entries(lemma).any { e ->
            e.kana.any { hira(it.text) == reading } && e.senses.any { posOk(it, pos) || "int" in it.pos } &&
                (!kana || e.pri > 0 || first.pos == "接頭辞")
        }
        return if (hit) join(run).copy(pos = pos) else null
    }

    private fun applyRuby(ts: MutableList<Token>, ruby: List<Ruby>) {
        for (r in ruby) { // a ruby span must not be cut by a token boundary
            val from = ts.indexOfFirst { it.a < r.end && it.b > r.start }
            val to = ts.indexOfLast { it.a < r.end && it.b > r.start }
            if (from < 0 || from == to) continue
            val part = ts.subList(from, to + 1).toList()
            var pos = part[0].a
            val guess = buildString {
                for (t in part) for (f in align(t.s, t.kana)) {
                    if (r.start <= pos && pos + f.text.length <= r.end) append(f.reading?.ifEmpty { null } ?: hira(f.text))
                    else if (pos < r.end && pos + f.text.length > r.start) append("?")
                    pos += f.text.length
                }
            }
            if (guess == hira(r.reading)) continue
            val merged = join(part).copy(pos = if (part.last().pos == "接尾辞") "名詞" else part.last().pos)
            for (k in to downTo from) ts.removeAt(k)
            ts.add(from, merged)
        }
        for (t in ts) {
            val spans = ruby.filter { t.a <= it.start && it.end <= t.b }
            if (spans.isEmpty()) {
                t.furi = if (t.pos in MARKS || t.s.any { it.isDigit() }) listOf(Furi(t.s, null)) else align(t.s, t.kana)
                continue
            }
            val guess = HashMap<Int, Furi>()
            var pos = t.a
            for (f in align(t.s, t.kana)) { guess[pos] = f; pos += f.text.length }
            val furi = mutableListOf<Furi>()
            pos = t.a
            for (r in spans.sortedWith(compareBy({ it.start }, { it.end }))) {
                while (pos < r.start) {
                    val g = guess[pos]
                    if (g != null && pos + g.text.length <= r.start) { furi += g; pos += g.text.length }
                    else { furi += Furi(t.s.substring(pos - t.a, r.start - t.a), null); pos = r.start }
                }
                furi += Furi(t.s.substring(r.start - t.a, r.end - t.a), r.reading)
                pos = r.end
            }
            while (pos < t.b) {
                val g = guess[pos] ?: Furi(t.s.substring(pos - t.a), null)
                furi += g
                pos += g.text.length
            }
            t.furi = furi
            t.ruby = true
        }
    }

    /** Gloss a word the dictionary lacks from its parts: 歩きくたびれる -> walk+get tired. */
    private fun compose(s: String): String {
        val parts = mutableListOf<String>()
        for (m in tokenizer.tokenize(Tokenizer.SplitMode.A, s)) {
            val pos = m.partOfSpeech()[0]
            val lemma = m.dictionaryForm()
            if (pos !in CONTENT || m.surface() == s) continue
            val entry = best(listOf(lemma, m.normalizedForm()).distinct(), guessReading(lemma), pos)
            parts += words["$lemma|$pos"] ?: entry?.let { shortGloss(it, pos) } ?: ""
        }
        return if (parts.size > 1 && parts.all { it.isNotEmpty() }) parts.joinToString("+") else ""
    }

    /** `before` is the piece just before, even punctuation; `later` is the word after next. */
    private fun gloss(t: Token, prev: Token?, next: Token?, before: Token?, later: Token?): Gloss {
        val (s) = t
        val pos = t.pos
        val lemma = t.lemma
        if (t.sub == "fixed") return fixed[s] ?: openers.getValue(s)
        if (t.sub == "phrase") return Gloss(t.gloss!!, null, best(listOf(lemma, s), dictReading(t), pos))
        if (pos == "助詞") {
            val base = if (t.sub == "接続助詞" && lemma == "で") "て" else lemma
            val hit = particles["$base|${t.sub}"] ?: particles.entries.firstOrNull { it.key.substringBefore('|') == base }?.value
            if (hit != null) {
                if (base == "と" && t.sub == "格助詞") {
                    if (prev == null || prev.pos in setOf("動詞", "助動詞", "形容詞", "助詞") || (next != null && next.lemma in quoting))
                        return Gloss("“…”", hit.note)
                    if (next != null && next.pos in setOf("名詞", "代名詞", "接頭辞")) return Gloss("and", hit.note)
                }
                return hit
            }
        }
        if (pos == "助動詞") {
            if (s == "です" && prev != null && (prev.pos == "形容詞" || prev.lemma in setOf("た", "ない", "たい")))
                return Gloss("(polite)", auxiliaries.getValue("です").note)
            (auxSurface["$lemma|$s"] ?: auxiliaries[lemma])?.let { return it }
        }
        if (t.helper) helpers[guessReading(lemma)]?.let { return it }
        if (pos == "動詞") {
            if (s == "なさい" && prev?.pos == "動詞") return Gloss("(do it!)", "Gentle command, as from a parent or teacher.")
            val negative = next != null && next.lemma in setOf("ない", "ぬ", "ます", "ん")
            if (lemma == "なる" && prev?.s == "ば" && negative)
                return Gloss("(must)", "〜ばならない: literally “if not …, it won’t do”, so “must”.")
            if ((lemma == "いけない" || (lemma == "いける" && negative)) && prev != null && prev.s in setOf("は", "ば", "と", "ちゃ", "じゃ"))
                return Gloss("be-OK", "〜てはいけない: “must not”. 〜なければいけない: “must”.")
            if (lemma == "やる" && next?.s == "て" && later != null && later.lemma in setOf("くる", "来る", "いく", "行く", "ゆく", "まいる"))
                return Gloss("come/go-along", "やってくる / やっていく: come or go there.")
        }
        val reading = dictReading(t)
        val numbered = prev != null && (prev.sub == "数詞" || NUMBER.matches(prev.s))
        val entry = best(listOf(lemma, t.norm, s).distinct(), if (numbered) null else reading, pos)
        if (before != null && before.s in setOf("（", "(") && next != null && next.s in setOf("）", ")") && s in weekdays)
            return Gloss(weekdays.getValue(s), "Day of the week.", entry)
        if (numbered && s in counters) return Gloss(counters.getValue(s), "Counter or unit after a number.", entry)
        DIGITS_UNIT.matchEntire(s)?.let { m ->
            val unit = m.groupValues[2]
            return Gloss("${m.groupValues[1]}-${counters[unit] ?: unit}", "Number with a counter.", entry)
        }
        if (s == "ください" || s == "下さい") return Gloss("please", "Polite request.", entry)
        if (entry == null && LATIN_WORD.matches(s)) return Gloss(s)
        words["$lemma|$pos"]?.let { return Gloss(it, null, entry) }
        if (t.sub == "固有名詞") {
            val known = entry != null && entry.kana.any { hira(it.text) == hira(reading) } &&
                (entry.pri > 0 || (t.sub2 == "地名" && KATAKANA.matches(s)))
            // In texts without kanji the tokenizer takes たけ (bamboo) for a person
            if (!known || (t.sub2 == "人名" && !HIRAGANA.matches(s))) return Gloss("(name)", "A name of a person or place.", if (known) entry else null)
        }
        if (t.sub == "数詞") return Gloss(if (s.all { it.isDigit() } || entry == null) s else shortGloss(entry, pos), "Number.", entry)
        if (entry == null) {
            if (KATAKANA.matches(s) && pos == "名詞") return Gloss("(name)", "Probably a name; it is not in the dictionary.")
            val parts = compose(s)
            if (parts.isEmpty() && pos in setOf("副詞", "感動詞")) return Gloss("(sound)", "Imitates a sound or a manner; it is not in the dictionary.")
            return Gloss(parts)
        }
        val g = shortGloss(entry, pos)
        if (pos == "動詞" && t.form.startsWith("意志推量形")) return Gloss("let’s-$g", "Volitional form: “let’s / I’ll / try to”.", entry)
        if (pos == "動詞" && t.form.startsWith("命令形")) return Gloss("$g!", "Command form.", entry)
        return Gloss(g, null, entry)
    }


    /**
     * One paragraph -> pieces. Pieces with "join" belong to the word before them.
     * `names` explains names (word -> gloss); `phrases` corrects words of this text, like PHRASES in glosses.py.
     */
    fun analyse(text: String, ruby: List<Ruby> = emptyList(), names: Map<String, String> = emptyMap(), phrases: Map<String, List<String>> = emptyMap()): List<JSONObject> {
        val ts = mergeDictionaryWords(rawTokens(text, phrases))
        applyRuby(ts, ruby)
        val out = mutableListOf<JSONObject>()
        var prev: Token? = null
        val words = ts.filter { it.pos != "空白" } // children's books put spaces between words
        var place = -1
        for ((i, t) in ts.withIndex()) {
            if (t.pos == "空白") { out += JSONObject().put("s", t.s).put("type", "space"); continue }
            place++
            if (t.pos in MARKS) {
                out += JSONObject().put("s", t.s).put("type", if (t.s.isBlank()) "space" else "punct")
                prev = null
                continue
            }
            val p = prev
            val afterTe = p != null && p.pos == "助詞" && p.sub == "接続助詞" && (p.lemma == "て" || p.lemma == "で")
            t.helper = afterTe && t.pos == "動詞" && t.sub == "非自立可能" && guessReading(t.lemma) in helpers
            val verbal = p != null && p.pos in setOf("動詞", "形容詞", "助動詞")
            val join = p != null && ts[i - 1] === p && (t.helper || (t.pos == "助動詞" && verbal) ||
                (t.pos == "助詞" && verbal && t.sub == "接続助詞" && t.lemma in setOf("て", "で", "ば", "ながら")) ||
                (t.lemma == "たり" && verbal) || t.pos == "接尾辞" || p.pos == "接頭辞")
            var g = gloss(t, p, words.getOrNull(place + 1), words.getOrNull(place - 1), words.getOrNull(place + 2))
            names[t.s]?.let { g = Gloss(it, "Name in this story.") }
            val furi = JSONArray()
            for (f in t.furi) furi.put(JSONArray().put(f.text).put(f.reading ?: JSONObject.NULL))
            out += JSONObject().put("s", t.s)
                .put("type", if (t.pos == "助詞") "particle" else if (t.pos == "助動詞" || t.helper) "ending" else "word")
                .put("furi", furi).put("kana", plain(t.furi)).put("gloss", g.text).put("note", g.note ?: JSONObject.NULL)
                .put("lemma", t.lemma).put("lemmaKana", dictReading(t)).put("pos", t.pos).put("sub", t.sub)
                .put("join", join).put("entry", g.entry?.id ?: JSONObject.NULL)
            prev = t
        }
        return out
    }

    companion object {
        fun phraseMap(o: JSONObject?): Map<String, List<String>> = o?.keys()?.asSequence()?.associateWith { o.getJSONArray(it).strings() } ?: emptyMap()

        private val KANJI = Regex("[\u4e00-\u9fff\u3400-\u4dbf々〆ヶ]")
        private val LATIN = Regex("[0-9０-９A-Za-zＡ-Ｚａ-ｚ]")
        private val LATIN_WORD = Regex("[A-Za-zＡ-Ｚａ-ｚ%％&]+")
        private val KATAKANA = Regex("[ァ-ヺー]{2,}")
        private val HIRAGANA = Regex("[\u3041-\u3096]{2,}")
        private val NUMBER = Regex("[0-9０-９一二三四五六七八九十百千]+|ひと|ふた|みっ|よっ|いつ|むっ|やっ")
        private val DIGITS_UNIT = Regex("([0-9０-９]+)([^0-9０-９]+)")
        private val KANA_RUNS = Regex("[\u3040-\u30ff]+|[^\u3040-\u30ff]+")
        private val INNER_PAREN = Regex("\\([^()]*\\)")
        private val INNER_PAREN_SPACE = Regex("\\s*\\([^()]*\\)")
        private val ARTICLE = Regex("^(to|a|an|the) (?=\\w)")
        private val SPACES = Regex("\\s+")
        private val MARKS = setOf("補助記号", "空白", "記号")
        private val CONTENT = setOf("名詞", "動詞", "形容詞", "形状詞", "副詞", "代名詞", "連体詞", "接頭辞", "接尾辞", "感動詞", "接続詞")
        private val POS = mapOf(
            "名詞" to listOf("n", "vs", "adj-na", "adj-no", "ctr", "num", "pn", "suf"), "代名詞" to listOf("pn", "n"),
            "動詞" to listOf("v"), "形容詞" to listOf("adj-i", "adj-ix", "aux-adj"), "形状詞" to listOf("adj-na", "adj-t", "adj-no", "n"),
            "副詞" to listOf("adv", "n-adv", "adj-na"), "連体詞" to listOf("adj-pn", "adj-f"), "接続詞" to listOf("conj"),
            "感動詞" to listOf("int", "exp"), "接頭辞" to listOf("pref", "n-pref"), "接尾辞" to listOf("suf", "n-suf", "ctr"),
            "助詞" to listOf("prt"), "助動詞" to listOf("aux", "cop"),
        )

        /** Groups pieces into sentences, keeping closing brackets with their sentence. */
        fun sentences(pieces: List<JSONObject>): JSONArray {
            val out = JSONArray()
            var cur = JSONArray()
            var ended = false
            for (p in pieces) {
                val s = p.getString("s")
                val punct = p.getString("type") == "punct"
                if (ended && !(punct && s.all { it in "」』）)。！？!?…～ー" })) { out.put(cur); cur = JSONArray(); ended = false }
                cur.put(p)
                if (punct && s.any { it in "。！？!?" }) ended = true
            }
            if (cur.length() > 0) out.put(cur)
            return out
        }
    }
}
