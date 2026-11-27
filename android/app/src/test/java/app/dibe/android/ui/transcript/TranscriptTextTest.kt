package app.dibe.android.ui.transcript

import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import app.dibe.android.data.AiThreadEntry
import app.dibe.android.data.Segment
import app.dibe.android.data.TranscriptRecord
import app.dibe.android.export.ExportContent
import app.dibe.android.ui.components.formatClock
import app.dibe.android.ui.recording.formingText
import app.dibe.android.ui.recording.livePosition
import app.dibe.android.ui.theme.DarkDibeColors
import app.dibe.android.ui.theme.DibeColors
import app.dibe.android.ui.theme.LightDibeColors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TranscriptTextTest {
    private fun record(vararg segments: Segment) =
        TranscriptRecord(name = "t", sourcePath = "", createdAt = "2026-11-09T08:00:00Z", segments = segments.toList())

    @Test
    fun segmentTimes_areCentiseconds() {
        assertEquals("01:05", formatClock(6_512L * 10))
        assertEquals("1:00:00", formatClock(360_000L * 10))
    }

    /** The matched slices of the original text: what would be highlighted. */
    private fun found(text: String, query: String) = findMatches(listOf(text), query).map { text.substring(it.start, it.end) }

    // The find cases are the desktop's (desktop/src/lib/find.test.ts): keep them in step.
    @Test
    fun find_ignoresCase_andFindsEveryOccurrenceWithoutOverlap() {
        assertEquals(listOf("John", "JOHN"), found("John met JOHN", "john"))
        assertEquals(listOf("aa", "aa"), found("aaaa", "aa"))
    }

    @Test
    fun find_ignoresHebrewPoints_keepingThemInsideTheHighlight() {
        // shin, shin dot, qamats, lamed, vav, holam, final mem
        val pointed = "\u05E9\u05C1\u05B8\u05DC\u05D5\u05B9\u05DD"
        assertEquals(listOf(pointed), found("אמר $pointed לכולם", "שלום"))
        assertEquals(listOf("שלום"), found("שלום", pointed))
        // The points after the last matched letter belong to the match, in the original's offsets.
        assertEquals(listOf(Match(0, 0, 6)), findMatches(listOf(pointed), "שלו"))
        // Cantillation goes too, from one end of the range to the other.
        assertEquals(1, found("א\u0591\u05AF\u05BD\u05BF\u05C4\u05C5\u05C7ב", "אב").size)
    }

    @Test
    fun find_keepsThePunctuationAmongThePoints() {
        for (mark in listOf('\u05C0', '\u05C3', '\u05C6')) {
            assertEquals(emptyList<String>(), found("א${mark}ב", "אב"))
            assertEquals(1, found("א${mark}ב", "א$mark").size)
        }
        // The maqaf is a hyphen, not a point.
        assertEquals(emptyList<String>(), found("בית\u05BEספר", "ביתספר"))
    }

    @Test
    fun find_readsHebrewAndCurlyQuotesAsTheKeyboardOnes_andTheMaqafAsAHyphen() {
        assertEquals(listOf("צה\u05F4ל"), found("צה\u05F4ל וגם ג\u05F3ון", "צה\"ל"))
        assertEquals(listOf("ג\u05F3ון"), found("צה\u05F4ל וגם ג\u05F3ון", "ג'ון"))
        assertEquals(listOf("\u201Cno\u201D"), found("He said \u201Cno\u201D", "\"no\""))
        assertEquals(listOf("\u2018a\u2019"), found("\u2018a\u2019", "'a'"))
        assertEquals(listOf("בית\u05BEספר"), found("בית\u05BEספר", "בית-ספר"))
    }

    @Test
    fun find_nothingForAnEmptyQuery_orOneOfMarksOnly_andTheQueryIsTakenAsTyped() {
        assertEquals(emptyList<String>(), found("שלום", ""))
        assertEquals(emptyList<String>(), found("שלום", "\u05B8"))
        assertEquals(emptyList<String>(), found("budget,", "budget "))
        assertEquals(listOf("budget "), found("budget talk", "Budget "))
    }

    @Test
    fun find_listsEachOccurrenceByItsLine_inReadingOrder() {
        assertEquals(listOf(Match(1, 0, 2), Match(1, 7, 9), Match(2, 0, 2)), findMatches(listOf("אין", "כן וגם כן", "כן"), "כן"))
    }

    @Test
    fun find_inTheSummary_countsOnlyWhatIsDisplayed() {
        val summary = "## **Budget**\n\n[קישור](http://budget.example) `budget`\n\n| Budget | b |\n|---|---|\n| x | **bud**get |\n\n" +
            "```dibe:chart\ntitle: budget\nbudget | 1\n```\n\n```dibe:compare\nbudget | c\n1 | 2\n```"
        val texts = summaryTexts(summary, listOf(AiThreadEntry("budget?", "- the *budget*\n> done")))
        // Heading, code span, table header and cell, the old comparison's header, the question, the answer.
        assertEquals(7, findMatches(texts, "budget").size)
        for (syntax in listOf("**", "##", "http", "dibe", "|", "```", "- the", "> done")) assertEquals(syntax, 0, findMatches(texts, syntax).size)
        assertEquals(listOf("אב", "גד"), summaryTexts("| אב | גד |\n|---|---|", emptyList()))
        // Neither two blocks nor two cells run into each other.
        assertEquals(0, findMatches(summaryTexts("אב\n\nגד\n\n| אב | גד |\n|---|---|", emptyList()), "בג").size)
        assertEquals(emptyList<String>(), summaryTexts(null, emptyList()))
    }

    @Test
    fun cursor_owesOneMoveForEachQueryOrStep_andNoneForTextArriving() {
        val cursor = FindCursor()
        assertNull(cursor.takeTarget(3))
        cursor.restart()
        assertEquals(0, cursor.takeTarget(3))
        // Asked again after more text arrived: nothing is owed.
        assertNull(cursor.takeTarget(9))
        val moves = cursor.moves
        cursor.step(1, 3)
        assertTrue(cursor.moves > moves)
        assertEquals(1, cursor.takeTarget(3))
        cursor.step(-1, 3)
        cursor.step(-1, 3)
        assertEquals(2, cursor.takeTarget(3))
        cursor.step(1, 3)
        assertEquals(0, cursor.takeTarget(3))
    }

    @Test
    fun cursor_aQueryThatFoundNothingNeverJumpsLater_andFollowsAListThatShrinks() {
        val cursor = FindCursor()
        cursor.restart()
        assertNull(cursor.takeTarget(0))
        assertNull(cursor.takeTarget(5))
        val moves = cursor.moves
        cursor.step(1, 0)
        assertEquals(moves, cursor.moves)
        assertNull(cursor.takeTarget(2))
        cursor.restart()
        cursor.step(-1, 5)
        assertEquals(4, cursor.current(5))
        // A line still forming was revised and lost matches.
        assertEquals(1, cursor.current(2))
        assertEquals(0, cursor.current(0))
        cursor.step(-1, 2)
        assertEquals(0, cursor.current(2))
    }

    @Test
    fun highlights_paintEveryMatchGreen_andTheCurrentOneDeeper() {
        val matches = findMatches(listOf("aa b aa", "aa"), "aa")
        fun painted(colors: DibeColors, segment: Int, text: String) =
            FindHighlights(matches, 1, colors).mark(AnnotatedString(text), segment).spanStyles.map { Triple(it.start, it.item.background, it.item.color) }
        assertEquals(
            listOf(Triple(0, Color(0xFFB9E2C4), Color(0xFF0F2418)), Triple(5, Color(0xFF1E6A2E), Color(0xFFF5FAF6))),
            painted(LightDibeColors, 0, "aa b aa"),
        )
        assertEquals(listOf(Triple(0, Color(0xFF2F5D40), Color(0xFFE6F3E9))), painted(DarkDibeColors, 1, "aa"))
        assertEquals(Color(0xFF8FD9A2) to Color(0xFF0C1710), DarkDibeColors.findActive to DarkDibeColors.onFindActive)
        assertEquals(emptyList<Any>(), painted(LightDibeColors, 2, "zz"))
    }

    @Test
    fun formingLine_dropsItsGlowOnceFindPaintsIt() {
        // A gradient is a shader, which on Android wins over any text colour laid on top of it.
        val glow = Brush.linearGradient(listOf(Color.Red, Color.Blue))
        fun shown(query: String): AnnotatedString {
            val highlights = FindHighlights(findMatches(listOf("one two"), query), 0, LightDibeColors)
            return formingText("one two ", glow, 1f) { highlights.mark(it, 0) }
        }
        assertEquals(listOf(glow), shown("zzz").spanStyles.mapNotNull { it.item.brush })
        val found = shown("one")
        assertEquals("one two", found.text)
        assertEquals(emptyList<Brush>(), found.spanStyles.mapNotNull { it.item.brush })
        assertEquals(LightDibeColors.findActive, found.spanStyles.single().item.background)
    }

    @Test
    fun liveLines_sitNewestFirst_underTheOneStillForming() {
        // Three finished lines and one forming: the forming line is line 3, at the live edge.
        assertEquals(listOf(3, 2, 1, 0), (0..3).map { livePosition(it, finals = 3, forming = true) })
        assertEquals(listOf(2, 1, 0), (0..2).map { livePosition(it, finals = 3, forming = false) })
    }

    @Test
    fun activeSegment_keepsThePreviousLineLitThroughAPause() {
        val segments = listOf(Segment(0, 100, "a"), Segment(300, 400, "b"), Segment(500, 600, "c"))
        assertEquals(0, activeSegment(segments, 0))
        assertEquals(0, activeSegment(segments, 250))
        assertEquals(1, activeSegment(segments, 300))
        assertEquals(2, activeSegment(segments, 9_999))
        assertEquals(-1, activeSegment(listOf(Segment(50, 100, "late")), 10))
        assertEquals(-1, activeSegment(emptyList(), 10))
    }

    @Test
    fun exportDirection_comesFromTheSummaryWhenOnlyItIsExported() {
        val english = TranscriptRecord(name = "n", sourcePath = "", createdAt = "", segments = listOf(Segment(0, 1, "hello")))
        // The Markdown around the words does not decide: neither a link target nor a fence's name.
        val hebrew = english.copy(summary = "```dibe:flow\nא -> ב\n```\n## סיכום of the talk")
        assertTrue(exportIsRtl(hebrew, ExportContent.SUMMARY))
        assertFalse(exportIsRtl(hebrew, ExportContent.BOTH))
        assertFalse(exportIsRtl(hebrew, ExportContent.TRANSCRIPT))
        val reversed = english.copy(segments = listOf(Segment(0, 1, "שלום")), summary = "Summary")
        assertFalse(exportIsRtl(reversed, ExportContent.SUMMARY))
        assertTrue(exportIsRtl(reversed.copy(summary = "12 %"), ExportContent.SUMMARY))
    }

    @Test
    fun isRtlText_followsTheFirstStrongLetter() {
        assertTrue(isRtlText("12:00 שלום world"))
        assertFalse(isRtlText("Hello שלום"))
        assertFalse(isRtlText("123 — !"))
        assertTrue(transcriptIsRtl(record(Segment(0, 1, " "), Segment(1, 2, "ברוכים הבאים"))))
    }

    @Test
    fun plainText_prefixesChosenOrDefaultSpeakerNames() {
        val r = record(Segment(0, 1, " Hi", speaker = 0), Segment(1, 2, "Yo ", speaker = 1), Segment(2, 3, "no one"))
            .copy(speakerNames = mapOf("0" to "Dana", "1" to " "))
        assertEquals("Dana: Hi\nSpeaker 2: Yo\nno one", plainText(r, "Speaker"))
    }
}
