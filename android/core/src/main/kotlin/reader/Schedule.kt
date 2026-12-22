package reader

import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import kotlin.math.max
import kotlin.math.roundToInt

/** Learning state of one card in one mode. `step` ≥ 0 while it is being (re)learned, -1 once it is in long-term review. */
data class CardState(val due: Long = 0, val days: Double = 0.0, val ease: Double = 2.5, val step: Int = 0, val reps: Int = 0, val lapses: Int = 0)

enum class Grade { AGAIN, HARD, GOOD, EASY }

/** Spaced repetition in the style of SM-2: short steps first, then growing intervals in days. */
object Schedule {
    private const val MINUTE = 60_000L
    private val STEPS = longArrayOf(1 * MINUTE, 10 * MINUTE)
    private const val MAX_DAYS = 3650.0

    /** Cards due in some days become due at 4 in the morning, so a day's reviews arrive together. */
    fun dayStart(now: Long, plusDays: Long, zone: ZoneId): Long =
        Instant.ofEpochMilli(now).atZone(zone).minusHours(4).toLocalDate().plusDays(plusDays)
            .atTime(LocalTime.of(4, 0)).atZone(zone).toInstant().toEpochMilli()

    fun answer(s: CardState, g: Grade, now: Long, zone: ZoneId = ZoneId.systemDefault()): CardState {
        val n = s.copy(reps = s.reps + 1)
        fun review(days: Double, ease: Double = s.ease): CardState {
            val d = days.coerceIn(1.0, MAX_DAYS)
            return n.copy(due = dayStart(now, d.roundToInt().toLong(), zone), days = d, ease = ease, step = -1)
        }
        if (s.step >= 0) { // new, learning or relearning
            val base = max(1.0, s.days)
            return when (g) {
                Grade.AGAIN -> n.copy(due = now + STEPS[0], step = 0)
                Grade.HARD -> n.copy(due = now + 5 * MINUTE, step = s.step)
                Grade.GOOD -> if (s.step + 1 < STEPS.size) n.copy(due = now + STEPS[s.step + 1], step = s.step + 1) else review(base)
                Grade.EASY -> review(max(4.0, base))
            }
        }
        return when (g) {
            Grade.AGAIN -> n.copy(due = now + STEPS[1], days = max(1.0, s.days * 0.3), ease = max(1.3, s.ease - 0.2), step = 1, lapses = s.lapses + 1)
            Grade.HARD -> review(max(s.days + 1, s.days * 1.2), max(1.3, s.ease - 0.15))
            Grade.GOOD -> review(max(s.days + 1, s.days * s.ease))
            Grade.EASY -> review(max(s.days + 2, s.days * s.ease * 1.3), s.ease + 0.15)
        }
    }

    /** “10 min”, “4 days”, “2.1 months”: how long until the card comes back. */
    fun label(from: Long, s: CardState): String {
        if (s.step >= 0) return "${max(1, ((s.due - from) / MINUTE.toDouble()).roundToInt())} min"
        val d = s.days.roundToInt()
        return when {
            d == 1 -> "1 day"
            d < 31 -> "$d days"
            d < 365 -> "%.1f months".format(java.util.Locale.ROOT, d / 30.4)
            else -> "%.1f years".format(java.util.Locale.ROOT, d / 365.0)
        }
    }
}
