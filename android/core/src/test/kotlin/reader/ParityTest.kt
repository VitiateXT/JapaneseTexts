package reader

import com.worksap.nlp.sudachi.Config
import com.worksap.nlp.sudachi.DictionaryFactory
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNotNull
import org.junit.Test
import java.io.File
import java.nio.file.Paths
import java.sql.DriverManager
import java.util.zip.GZIPInputStream

/** The Kotlin analyser must break every library paragraph down exactly as the PC app does. */
class ParityTest {
    private class Jdbc(path: String) : DictSource {
        val db = DriverManager.getConnection("jdbc:sqlite:file:$path?mode=ro")!!
        val q = db.prepareStatement(ENTRY_SQL)!!
        override fun entries(form: String): List<String> { q.setString(1, form); return q.executeQuery().use { r -> buildList { while (r.next()) add(r.getString(1)) } } }
        override fun kanji(ch: String): String? = null
    }

    @Test fun sameAsPcApp() {
        val file = System.getProperty("parity")
        assumeNotNull(file)
        val dic = DictionaryFactory().create(Config.defaultConfig().systemDictionary(Paths.get(System.getProperty("sudachi"))))
        val a = Analyzer(dic.create(), Jdbc(System.getProperty("dict")), JSONObject(File(System.getProperty("glosses")).readText()))
        var paragraphs = 0; var pieces = 0; var different = 0
        GZIPInputStream(File(file).inputStream()).bufferedReader().forEachLine { l ->
            val o = JSONObject(l)
            val ruby = o.getJSONArray("ruby").let { r -> List(r.length()) { r.getJSONArray(it).let { x -> Analyzer.Ruby(x.getInt(0), x.getInt(1), x.getString(2)) } } }
            val names = o.getJSONObject("names").let { n -> n.keys().asSequence().associateWith { n.getString(it) } }
            val got = a.analyse(o.getString("text"), ruby, names, Analyzer.phraseMap(o.getJSONObject("phrases")))
            val want = o.getJSONArray("out")
            paragraphs++; pieces += want.length()
            if (!JSONArray(got).similar(want)) {
                different++
                if (different <= 12) {
                    val i = (0 until minOf(got.size, want.length())).firstOrNull { !got[it].similar(want.getJSONObject(it)) }
                    println("${o.getString("id")} #${o.getInt("i")}\n  pc    ${i?.let { want.get(it) }}\n  phone ${i?.let { got[it] }}")
                }
            }
        }
        println("PARITY $paragraphs paragraphs, $pieces pieces, $different paragraphs differ")
        assertTrue("$different paragraphs differ", different == 0)
    }
}
