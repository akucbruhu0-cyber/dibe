package app.dibe.android.export

import android.graphics.Canvas
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PdfPaginationTest {
    private val bottoms = intArrayOf(10, 20, 30, 40)

    @Test
    fun takesTheLinesThatFit() {
        assertEquals(2, fitLines(bottoms, 0, 25f))
        assertEquals(4, fitLines(bottoms, 0, 40f))
        assertEquals(4, fitLines(bottoms, 2, 20f)) // from line 2 the slice starts at 20
        assertEquals(3, fitLines(bottoms, 2, 19f))
    }

    /** A row whose cells have these many 10-point lines: 10 points a line, and 8 of padding. */
    private fun row(vararg lines: Int, lineHeights: List<Int> = lines.map { 10 }, frame: (Float) -> Unit = {}, text: (Int) -> Unit = {}) =
        PdfRow(lines.mapIndexed { cell, count -> IntArray(count) { (it + 1) * lineHeights[cell] } }, { _, height -> frame(height) }) { _, cell -> text(cell) }

    /** Lays the table out and returns, for each page, the names of the row pieces drawn on it. */
    private fun drawn(header: Int, vararg rows: Int, before: Float = 0f): List<List<String>> {
        val seen = mutableListOf<String>()
        fun named(name: String, lines: Int) = row(lines, frame = { seen += name })
        val pages = PdfWriter.Pages()
        pages.y += before
        pages.table(named("H", header), rows.mapIndexed { i, lines -> named("r$i", lines) })
        return pages.replay { seen.toList().also { seen.clear() } }
    }

    private fun <T> PdfWriter.Pages.replay(page: () -> T): List<T> {
        val canvas = Canvas()
        return pages.map { operations ->
            operations.forEach { it(canvas) }
            page()
        }
    }

    @Test
    fun rowsMoveWholeToTheNextPage_underARepeatedHeader() {
        assertEquals(listOf(listOf("H", "r0", "r1"), listOf("H", "r2")), drawn(2, 30, 30, 30))
        // The header never ends a page alone: it moves on with the first row.
        assertEquals(listOf(emptyList(), listOf("H", "r0")), drawn(2, 10, before = 650f))
        assertEquals(listOf(listOf("H")), drawn(2))
        // Nor when the first row is taller than a page: with no room for a line of it, both move.
        assertEquals(emptyList<String>(), drawn(2, 100, before = 685f).first())
    }

    @Test
    fun aRowTooTallToSitUnderTheHeaderIsDividedBelowIt() {
        // 708 points fit an empty page, but not under the 48-point header every table page carries.
        assertEquals(listOf(listOf("H", "r0", "r1"), listOf("H", "r1")), drawn(4, 10, 70))
        // As the first row too: the header is never left behind on a page of its own.
        assertEquals(listOf(listOf("H", "r0"), listOf("H", "r0")), drawn(4, 70))
    }

    @Test
    fun sixtyRowsAreEachPlacedWholeAndOnce_underAHeaderOnEveryPage_whereverTheTableStarts() {
        // One to six lines a row, and now and then a tall one that still fits a sideways page.
        val rows = List(60) { if (it % 13 == 5) 30 else it * 7 % 6 + 1 }
        for (landscape in listOf(false, true)) {
            val room = PdfWriter.Pages(landscape).run { bottom - PdfWriter.MARGIN }
            for (before in 0..room.toInt()) {
                val pieces = mutableListOf<Pair<String, Float>>()
                fun named(name: String, lines: Int) = row(lines, frame = { pieces += name to it })
                val pages = PdfWriter.Pages(landscape)
                pages.y += before
                pages.table(named("H", 2), rows.mapIndexed { i, lines -> named("r$i", lines) })
                val drawn = pages.replay { pieces.toList().also { pieces.clear() } }
                val at = "landscape=$landscape before=$before"
                val placed = drawn.flatten().filter { it.first != "H" }
                assertEquals(at, rows.mapIndexed { i, lines -> "r$i" to lines * 10f + 8f }, placed)
                drawn.forEachIndexed { index, page ->
                    // The first page is empty when not even the header and a row fit under what is on it.
                    if (index == 0 && page.isEmpty()) return@forEachIndexed
                    assertEquals(at, "H", page.first().first)
                    assertTrue(at, page.size > 1 && page.count { it.first == "H" } == 1)
                    val used = page.sumOf { it.second.toDouble() } + if (index == 0) before else 0
                    assertTrue("$at page=$index used=$used", used <= room)
                }
            }
        }
    }

    @Test
    fun aRowTallerThanAPageIsDividedBetweenLines_andEnds() {
        // 722 points of page less a 28-point header leave room for 68 lines of the row a page.
        assertEquals(List(3) { listOf("H", "r0") } + listOf(listOf("H", "r0", "r1")), drawn(2, 220, 4))
        // A header taller than a page, which is then not repeated: it still finishes.
        assertEquals(listOf(listOf("H"), listOf("H", "r0")), drawn(100, 10))
    }

    @Test
    fun everyCellOfADividedRowShowsEachOfItsLinesOnce_whateverTheirHeights() {
        val heights = mutableListOf<Float>()
        val texts = mutableListOf<Int>()
        val pages = PdfWriter.Pages()
        // Lines of 14 and 15 points share no cut but the row's edges; the third cell ends on page one.
        pages.table(row(1), listOf(row(100, 100, 1, lineHeights = listOf(14, 15, 10), frame = { heights += it }, text = { texts += it })))
        val perPage = pages.replay { texts.toList().also { texts.clear() } }
        assertEquals(listOf(listOf(0, 1, 2), listOf(0, 1), listOf(0, 1)), perPage)
        assertTrue(heights.all { it <= 722f })
    }

    @Test
    fun aSingleLineTallerThanAPageIsClipped_notLoopedOn() {
        val pages = PdfWriter.Pages()
        pages.table(row(1), listOf(row(1, 100, lineHeights = listOf(2000, 10))))
        // Two pages for the cell of short lines, then one for the line that never fits.
        assertEquals(3, pages.pages.size)
    }

    @Test
    fun columnWidths_followTheLongestText_withoutStarvingAny() {
        // Weights 10, 40 and 20: a one-word column keeps its place beside a paragraph.
        assertEquals(listOf(60f, 240f, 120f), columnWidths(listOf(2, 1000, 20), 420f))
        assertEquals(listOf(240f, 240f), columnWidths(listOf(0, 0), 480f))
        assertEquals(475f, columnWidths(List(12) { it * 50 }, 475f).sum(), 0.01f)
    }

    @Test
    fun noneWhenTheFirstLineDoesNotFit() {
        assertEquals(1, fitLines(bottoms, 1, 9f))
        assertEquals(0, fitLines(bottoms, 0, 9.9f))
    }
}
