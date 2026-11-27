package app.dibe.android.export

import app.dibe.android.data.AiThreadEntry
import app.dibe.android.data.TranscriptRecord
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Large tables keep every row and cell, and one of more than six columns turns the page on its side. */
class LargeTableTest {
    /** Cell texts end in `|` only through the Markdown, so `r1c1` never matches inside `r11c1`. */
    private fun markdown(columns: Int, rows: Int): String {
        fun line(cell: (Int) -> String) = (1..columns).joinToString(" | ", "| ", " |", transform = cell)
        return (listOf(line { "h$it" }, line { "---" }) + (1..rows).map { r -> line { "r${r}c$it" } }).joinToString("\n")
    }

    private fun cellNames(columns: Int, rows: Int) = (1..rows).flatMap { r -> (1..columns).map { "r${r}c$it" } }

    private val shapes = listOf(5 to 10, 10 to 5, 12 to 60)

    private fun record(summary: String, vararg answers: String) = TranscriptRecord(
        name = "n", sourcePath = "", createdAt = "", segments = emptyList(),
        summary = summary, thread = answers.map { AiThreadEntry("q", it) },
    )

    private val summaryOnly = ExportOptions(ExportFormat.DOCX, content = ExportContent.SUMMARY)

    private fun count(text: String, pattern: String) = Regex(pattern).findAll(text).count()

    @Test
    fun wordKeepsEveryRowAndCell() {
        for ((columns, rows) in shapes) {
            val document = DocxWriter.document(record(markdown(columns, rows)), summaryOnly)
            assertEquals(rows + 1, count(document, "<w:tr>"))
            assertEquals((rows + 1) * columns, count(document, "<w:tc>"))
            assertEquals(columns, count(document, "<w:gridCol "))
            val texts = Regex(">(r\\d+c\\d+)<").findAll(document).map { it.groupValues[1] }.toList()
            assertEquals(cellNames(columns, rows), texts)
        }
        val large = DocxWriter.document(record(markdown(12, 60)), summaryOnly)
        assertEquals(61, count(large, "<w:tr>"))
        assertEquals(732, count(large, "<w:tc>"))
    }

    @Test
    fun htmlKeepsEveryRowAndCell() {
        for ((columns, rows) in shapes) {
            val html = markdownToHtml(markdown(columns, rows), 2)
            assertEquals(rows + 1, count(html, "<tr>"))
            assertEquals(columns, count(html, "<th dir"))
            assertEquals(cellNames(columns, rows), Regex("<td dir=\"auto\">([^<]*)</td>").findAll(html).map { it.groupValues[1] }.toList())
        }
    }

    @Test
    fun plainTextKeepsEveryRowAndCell() {
        for ((columns, rows) in shapes) {
            val expected = (1..rows).joinToString("\n") { r ->
                (1..columns).joinToString("\n") { c -> "${if (c == 1) "" else "  "}• h$c: r${r}c$c" }
            }
            assertEquals(expected, markdownToText(markdown(columns, rows)))
        }
    }

    @Test
    fun moreThanSixColumnsAnywhereExportedTurnsThePage() {
        val six = markdown(6, 2)
        val seven = markdown(7, 2)
        val both = summaryOnly.copy(content = ExportContent.BOTH)
        assertFalse(hasWideTable(record(six, six), both.copy(includeThread = true)))
        assertTrue(hasWideTable(record(seven), summaryOnly))
        assertTrue(hasWideTable(record("$six\n\n$seven"), both))
        // An old comparison fence is a table too.
        assertTrue(hasWideTable(record("```dibe:compare\n1|2|3|4|5|6|7\n```"), summaryOnly))
        assertFalse(hasWideTable(record("```\n$seven\n```"), summaryOnly))
        // Only what goes into the file counts.
        assertFalse(hasWideTable(record(seven), summaryOnly.copy(content = ExportContent.TRANSCRIPT)))
        assertFalse(hasWideTable(record(six, seven), summaryOnly))
        assertTrue(hasWideTable(record(six, seven), summaryOnly.copy(includeThread = true)))
    }

    @Test
    fun wordTurnsTheWholeDocumentAndWidensTheTables() {
        fun document(columns: Int) = DocxWriter.document(record(markdown(columns, 2)), summaryOnly)
        fun gridWidth(document: String) = Regex("<w:gridCol w:w=\"(\\d+)\"/>").findAll(document).sumOf { it.groupValues[1].toInt() }
        val upright = document(6)
        assertTrue(upright.contains("<w:pgSz w:w=\"11906\" w:h=\"16838\"/>"))
        assertTrue(gridWidth(upright) in 9020..9026)
        val turned = document(7)
        assertTrue(turned.contains("<w:pgSz w:w=\"16838\" w:h=\"11906\" w:orient=\"landscape\"/>"))
        assertTrue(gridWidth(turned) in 13951..13958)
    }

    @Test
    fun pdfTurnsThePageForTheSameTables() {
        val upright = PdfWriter.pagesFor(record(markdown(6, 2)), summaryOnly)
        assertEquals(listOf(595, 842), listOf(upright.pageWidth, upright.pageHeight))
        assertEquals(475f, upright.contentWidth)
        assertEquals(782f, upright.bottom)
        val turned = PdfWriter.pagesFor(record(markdown(7, 2)), summaryOnly)
        assertEquals(listOf(842, 595), listOf(turned.pageWidth, turned.pageHeight))
        assertEquals(722f, turned.contentWidth)
        assertEquals(535f, turned.bottom)
    }
}
