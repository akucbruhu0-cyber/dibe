package app.dibe.android.ui.transcript

import app.dibe.android.export.markdownToHtml
import app.dibe.android.export.markdownToText
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownTest {
    @Test
    fun parseMarkdown_readsTheBlocksSummariesUse() {
        val blocks = parseMarkdown(
            """
            ## Overview
            The team met
            on Monday.

            - First
              * Nested
            - [x] Booked
            - [ ] Pay
            3. Third
            > Quoted
            > on.
            ---
            ```
            code *raw*
            ```
            """.trimIndent(),
        )
        assertEquals(10, blocks.size)
        val heading = blocks[0] as MdBlock.Heading
        assertEquals(2, heading.level)
        assertEquals("Overview", heading.text.text)
        assertEquals("The team met on Monday.", (blocks[1] as MdBlock.Paragraph).text.text)
        assertEquals(MdBlock.Item(inlineMarkdown("First"), 0, "•"), blocks[2])
        assertEquals(1, (blocks[3] as MdBlock.Item).depth)
        assertEquals(true, (blocks[4] as MdBlock.Item).checked)
        assertEquals(false, (blocks[5] as MdBlock.Item).checked)
        assertEquals("3.", (blocks[6] as MdBlock.Item).marker)
        assertEquals("Quoted on.", (blocks[7] as MdBlock.Quote).text.text)
        assertEquals(MdBlock.Rule, blocks[8])
        assertEquals("code *raw*", (blocks[9] as MdBlock.Code).text)
    }

    private fun table(markdown: String) = parseMarkdown(markdown).filterIsInstance<MdBlock.Table>().single()

    private fun MdBlock.Table.cells() = listOf(header.map { it.text }) + rows.map { row -> row.map { it.text } }

    private fun cells(markdown: String) = table(markdown).cells()

    @Test
    fun tables_readHeaderRowsAndInlineMarks() {
        val table = table("| קטגוריה | הגדרה |\n| :--- | :--- |\n| **זמן** | משער |")
        assertEquals(listOf(listOf("קטגוריה", "הגדרה"), listOf("זמן", "משער")), table.cells())
        assertEquals(FontWeight.Bold, table.rows[0][0].spanStyles.single().item.fontWeight)
        assertEquals(true, table.rtl)
    }

    @Test
    fun tables_keepEmptyCells_oneColumn_headerOnly_andEscapedPipes() {
        assertEquals(
            listOf(listOf("", "A", "B"), listOf("x", "1", "2"), listOf("", "3", "4")),
            cells("| | A | B |\n|-|-|-|\n| x | 1 | 2 |\n| | 3 | 4 |"),
        )
        assertEquals(listOf(listOf("פריט"), listOf("א")), cells("| פריט |\n| --- |\n| א |"))
        assertEquals(listOf(listOf("a", "b")), cells("| a | b |\n|---|---|"))
        assertEquals(listOf(listOf("a | b", "c")), cells("| a \\| b | c |\n|---|---|"))
    }

    @Test
    fun tables_keepEveryRow_andPadOrTruncateEachToTheHeader() {
        val long = "| n |\n|---|\n" + (1..40).joinToString("\n") { "| $it |" }
        assertEquals(40, table(long).rows.size)
        assertEquals(
            listOf(listOf("a", "b"), listOf("1", ""), listOf("1", "2")),
            cells("a | b\n--- | ---\n| 1 |\n| 1 | 2 | 3 |"),
        )
    }

    @Test
    fun tables_needAMatchingSeparator_andAreNeverReadInsideCode() {
        val mismatch = "| a | b |\n|---|"
        val fenced = "```\n| a | b |\n|---|---|\n```"
        for (markdown in listOf(mismatch, fenced, "a | b\n---")) {
            assertTrue(parseMarkdown(markdown).none { it is MdBlock.Table })
            assertTrue(app.dibe.android.export.parseMarkdown(markdown).none { it is app.dibe.android.export.Block.Table })
        }
    }

    @Test
    fun tables_endTheParagraphOrListBeforeThem_andABlankLineEndsThem() {
        val blocks = parseMarkdown("Intro\n| a |\n|---|\n| 1 |\n\nAfter | pipe\n- item\n| b |\n|---|")
        assertEquals(
            listOf("Paragraph", "Table", "Paragraph", "Item", "Table"),
            blocks.map { it.javaClass.simpleName },
        )
        val exported = app.dibe.android.export.parseMarkdown("Intro\n| a |\n|---|\n| 1 |\ntail")
        assertEquals(listOf("Paragraph", "Table", "Paragraph"), exported.map { it.javaClass.simpleName })
    }

    @Test
    fun tableDirection_followsItsOwnFirstStrongLetter() {
        assertEquals(false, table("| Name | שם |\n|---|---|").rtl)
        assertEquals(true, table("| 1 | 2 |\n|---|---|\n| דנה | Dana |").rtl)
        assertEquals(null, table("| 1 | 2 |\n|---|---|\n| 3 | % |").rtl)
    }

    @Test
    fun plainText_writesEachRowAsLabelledItems() {
        assertEquals("• שם: דנה\n  • ציון: 90", markdownToText("| שם | ציון |\n|---|---|\n| דנה | 90 |"))
        assertEquals(
            "לפני\n\n• x\n  • A: 1\n  • B: 2\n• A: 3\n  • B: 4\n\nאחרי",
            markdownToText("לפני\n| | A | B |\n|-|-|-|\n| x | **1** | 2 |\n| | | |\n| | 3 | 4 |\n\nאחרי"),
        )
        assertEquals("A · B", markdownToText("| | A | B |\n|-|-|-|"))
        assertEquals("a\n\nb", markdownToText("a\n\n| x |\n|-|\n| |\n\nb"))
    }

    @Test
    fun html_drawsARealTableInItsOwnDirection() {
        assertEquals(
            "<div class=\"table-wrap\"><table dir=\"rtl\"><thead><tr><th dir=\"auto\">שם</th><th dir=\"auto\">&lt;b&gt;</th></tr></thead>" +
                "<tbody><tr><td dir=\"auto\"><strong>דנה</strong></td><td dir=\"auto\"></td></tr></tbody></table></div>",
            markdownToHtml("| שם | <b> |\n|---|---|\n| **דנה** |", 2),
        )
        // No letter of its own: no direction, so it takes the document's.
        assertTrue(markdownToHtml("| 1 |\n|---|", 2).contains("<table><thead>"))
    }

    @Test
    fun screenColumns_fillTheWidth_wrapToFit_andOnlyThenScroll() {
        // At density 1 a pixel is a dp. Narrow content is stretched to the frame.
        assertEquals(listOf(100, 300), fitColumns(listOf(60, 180), listOf(40, 50), 400, 1f))
        // Too wide on one line, but it fits once wrapped.
        assertEquals(listOf(200, 200), fitColumns(listOf(240, 240), listOf(60, 60), 400, 1f))
        // Too wide even wrapped: each column keeps its least width (a long word sets it) and the table scrolls.
        assertEquals(listOf(112, 200, 112), fitColumns(listOf(500, 500, 500), listOf(60, 200, 90), 400, 1f))
    }

    @Test
    fun screenColumns_ofAWideTableScrollInsteadOfBeingSqueezed() {
        // A 360 dp phone at three pixels a dp.
        val phone = 1080
        for (columns in listOf(10, 12)) {
            // Sentences: no column goes under 112 dp, so the table is several screens wide.
            val prose = fitColumns(List(columns) { 1500 }, List(columns) { 150 }, phone, 3f)
            assertEquals(List(columns) { 336 }, prose)
            // Bare numbers: still 56 dp each, which no phone holds ten of.
            val numbers = fitColumns(List(columns) { 30 }, List(columns) { 30 }, phone, 3f)
            assertEquals(List(columns) { 168 }, numbers)
            assertTrue(numbers.sum() > phone)
        }
    }

    @Test
    fun inlineMarkdown_stylesBoldItalicAndDropsLinkTargets() {
        val text = inlineMarkdown("A **bold** and *it **mixed** al* [site](https://x.y) `c` 2 * 3")
        assertEquals("A bold and it mixed al site c 2 * 3", text.text)
        val bold = text.spanStyles.filter { it.item.fontWeight == FontWeight.Bold }.map { text.text.substring(it.start, it.end) }
        val italic = text.spanStyles.filter { it.item.fontStyle == FontStyle.Italic }.map { text.text.substring(it.start, it.end) }
        assertEquals(listOf("bold", "mixed"), bold)
        assertEquals(listOf("it mixed al"), italic)
    }

    @Test
    fun inlineMarkdown_leavesUnclosedMarkersAsText() {
        assertEquals("**open and `tick", inlineMarkdown("**open and `tick").text)
        assertTrue(inlineMarkdown("\\*literal\\*").spanStyles.isEmpty())
    }
}
