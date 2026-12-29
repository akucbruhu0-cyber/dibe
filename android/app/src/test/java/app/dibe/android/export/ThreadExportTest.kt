package app.dibe.android.export

import app.dibe.android.data.AiThreadEntry
import app.dibe.android.data.Segment
import app.dibe.android.data.TranscriptRecord
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Follow-up questions go after the summary, as the desktop writes them, and never without the summary. */
class ThreadExportTest {
    private val record = TranscriptRecord(
        name = "Talk", sourcePath = "", createdAt = "", segments = listOf(Segment(0, 100, "hi")),
        summary = "A short summary.", thread = listOf(AiThreadEntry("Why?", "Because **so**.")),
    )
    private val options = ExportOptions(format = ExportFormat.MD, content = ExportContent.SUMMARY, includeThread = true, threadLabel = "Follow-ups")

    @Test
    fun markdownCarriesThemAfterTheSummary() {
        assertTrue(Exporter.text(record, options).contains("A short summary.\n\n## Follow-ups\n\n> **Why?**\n\nBecause **so**."))
        assertFalse(Exporter.text(record, options.copy(content = ExportContent.TRANSCRIPT)).contains("Why?"))
        assertFalse(Exporter.text(record, options.copy(includeThread = false)).contains("Why?"))
    }

    private val legacy = record.copy(
        summary = "```dibe:compare\nA | B\n1 | 2\n```",
        thread = listOf(AiThreadEntry("Why?", "```dibe:table\nC\n3\n```")),
    )

    @Test
    fun markdownWritesOldComparisonsAsTables_whileStoredTextFormatsStayAsStored() {
        val markdown = Exporter.text(legacy, options)
        assertTrue(markdown.contains("| A | B |\n| --- | --- |\n| 1 | 2 |\n\n## Follow-ups"))
        assertTrue(markdown.contains("| C |\n| --- |\n| 3 |"))
        assertFalse(markdown.contains("dibe:"))
        for (format in listOf(ExportFormat.JSON, ExportFormat.CSV)) {
            assertTrue(Exporter.text(legacy, options.copy(format = format)).contains("dibe:compare"))
        }
        assertTrue(Exporter.text(legacy, options.copy(format = ExportFormat.TXT)).contains("• A: 1\n  • B: 2"))
    }

    @Test
    fun htmlStylesTablesOnlyWhenThereIsOne() {
        val html = Exporter.text(legacy, options.copy(format = ExportFormat.HTML))
        assertTrue(html.contains(".html .table-wrap{overflow-x:auto") && html.contains("border-collapse:collapse;width:100%"))
        assertTrue(html.contains("<th dir=\"auto\">A</th>") && html.contains("<td dir=\"auto\">3</td>"))
        val plain = Exporter.text(record, options.copy(format = ExportFormat.HTML))
        assertFalse("table-wrap" in plain || "border-collapse" in plain)
    }

    @Test
    fun htmlDrawsTheQuestionInABubble() {
        val html = Exporter.text(record, options.copy(format = ExportFormat.HTML))
        assertTrue(html.contains("<div class=\"question\">Why?</div>"))
        assertFalse(html.contains("&gt; **Why?**"))
    }
}
