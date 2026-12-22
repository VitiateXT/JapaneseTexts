package reader

import org.junit.Assert.*
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId

class CoreTest {
    private val zone = ZoneId.of("Europe/Berlin")
    private fun at(s: String) = LocalDateTime.parse(s).atZone(zone).toInstant().toEpochMilli()
    private fun ans(s: CardState, g: Grade, now: Long) = Schedule.answer(s, g, now, zone)

    @Test fun newCardNeedsTwoGoodAnswers() {
        val now = at("2026-12-22T20:00")
        val a = ans(CardState(), Grade.GOOD, now)
        assertEquals("10 min", Schedule.label(now, a))
        val b = ans(a, Grade.GOOD, a.due)
        assertEquals(at("2026-12-23T04:00"), b.due)
        assertEquals("1 day", Schedule.label(now, b))
        assertEquals("4 days", Schedule.label(now, ans(CardState(), Grade.EASY, now)))
        assertEquals("1 min", Schedule.label(now, ans(a, Grade.AGAIN, now)))
    }
    @Test fun intervalsGrowAndLapsesShrinkThem() {
        var s = CardState(step = -1, days = 1.0); var now = at("2026-12-22T20:00"); var last = 1.0
        repeat(6) { s = ans(s, Grade.GOOD, now); assertTrue(s.days > last); last = s.days; now = s.due + 3_600_000 }
        assertTrue(s.days in 100.0..400.0)
        val hard = ans(s, Grade.HARD, now); val good = ans(s, Grade.GOOD, now); val easy = ans(s, Grade.EASY, now)
        assertTrue(hard.days < good.days && good.days < easy.days)
        val again = ans(s, Grade.AGAIN, now)
        assertEquals(1, again.lapses); assertEquals("10 min", Schedule.label(now, again)); assertTrue(again.days < s.days)
        var low = s; repeat(30) { low = ans(low, Grade.AGAIN, now).copy(step = -1) }; assertTrue(low.ease >= 1.3 && low.days >= 1.0)
        var high = s; repeat(60) { high = ans(high, Grade.EASY, now) }; assertTrue(high.days <= 3650)
    }
    @Test fun lateNightCountsAsTheSameDay() {
        assertEquals(at("2026-12-23T04:00"), Schedule.dayStart(at("2026-12-23T01:30"), 1, zone))
        assertEquals(at("2026-12-24T04:00"), Schedule.dayStart(at("2026-12-23T04:30"), 1, zone))
        assertEquals(at("2026-03-30T04:00"), Schedule.dayStart(at("2026-03-28T12:00"), 2, zone)) // across the clock change
    }
    @Test fun pastedText() {
        val p = Aozora.line("　｜私《わたし》は猫《ねこ》が好きです。［＃改ページ］")
        assertEquals("私は猫が好きです。", p.getString("text"))
        assertEquals("[[0,1,\"わたし\"],[2,3,\"ねこ\"]]", p.getJSONArray("ruby").toString())
        val r = Aozora.parse("題\n作者\n\n" + "-".repeat(40) + "\n記号\n" + "-".repeat(40) + "\n\n一\n　本文です。\n\n底本：「x」\n")
        assertEquals("題", r.title); assertEquals("作者", r.author); assertEquals(2, r.paragraphs.length())
        assertTrue(r.paragraphs.getJSONObject(0).getBoolean("heading"))
        assertEquals(1, Aozora.parse("今日は暑い。").paragraphs.length()); assertNull(Aozora.parse("今日は").title)
    }
}
