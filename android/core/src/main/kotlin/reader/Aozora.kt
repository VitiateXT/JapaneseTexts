package reader

import org.json.JSONArray
import org.json.JSONObject

/** Reads pasted text, including Aozora Bunko files with 《furigana》 and ［＃notes］. Port of app/aozora.py. */
object Aozora {
    private const val KANJI = "\u4e00-\u9fff\u3400-\u4dbf々〆ヶ"
    private val TOKEN = Regex("｜([^《｜]+)《([^》]+)》|([$KANJI]+|[Ａ-Ｚａ-ｚA-Za-z]+)《([^》]+)》")
    private val GAIJI = Regex("※［＃[^］]*?U\\+([0-9A-Fa-f]{4,5})[^］]*］")
    private val NOTE = Regex("［＃[^］]*］")
    private val HEADING = Regex("［＃[^］]*見出し[^］]*］")
    private val NUMBER_LINE = Regex("[一二三四五六七八九十〇０-９0-9]{1,4}")
    private val FOOTER = Regex("\n底本[：:]")
    private val RULE = Regex("\n-{20,}\n")

    class Result(val title: String?, val author: String?, val paragraphs: JSONArray, val chars: Int)

    private fun Char.blank() = this == '\u3000' || this == ' '

    fun line(raw: String): JSONObject {
        val heading = HEADING.containsMatchIn(raw)
        val line = raw.replace(GAIJI) { String(Character.toChars(it.groupValues[1].toInt(16))) }.replace("※［＃", "〓［＃").replace(NOTE, "")
        val text = StringBuilder()
        val ruby = mutableListOf<Triple<Int, Int, String>>()
        var pos = 0
        for (m in TOKEN.findAll(line)) {
            text.append(line, pos, m.range.first)
            val g = m.groupValues
            val base = g[1].ifEmpty { g[3] }
            ruby += Triple(text.length, text.length + base.length, g[2].ifEmpty { g[4] })
            text.append(base)
            pos = m.range.last + 1
        }
        text.append(line.substring(pos).replace("｜", ""))
        val lead = text.length - text.toString().trimStart { it.blank() }.length
        val clean = text.toString().trim { it.blank() }
        return JSONObject().put("text", clean)
            .put("ruby", JSONArray().apply { ruby.forEach { (a, b, r) -> put(JSONArray().put(a - lead).put(b - lead).put(r)) } })
            .put("heading", heading || NUMBER_LINE.matches(clean))
    }

    fun parse(input: String): Result {
        var source = input.replace("\r\n", "\n").replace("\r", "\n")
        var head = emptyList<String>()
        val footer = FOOTER.find(source)
        if (footer != null) source = source.substring(0, footer.range.first)
        val parts = source.split(RULE)
        if (parts.size >= 3) {
            head = parts[0].lines()
            source = parts.drop(2).joinToString("\n")
        } else if (footer != null) {
            head = source.substringBefore("\n\n").lines()
            source = source.substringAfter("\n\n", "")
        }
        head = head.map { it.trim() }.filter { it.isNotEmpty() }
        val out = JSONArray()
        var chars = 0
        for (l in source.lines()) {
            val p = line(l.trim())
            val t = p.getString("text")
            if (t.isNotEmpty()) { out.put(p); chars += t.length }
        }
        return Result(head.firstOrNull(), head.drop(1).joinToString(" / ").ifEmpty { null }, out, chars)
    }
}
