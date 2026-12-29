package app.dibe.android.ui.transcript

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VisualTest {
    @Test
    fun chart_readsRowsColorsAndLooseNumbers() {
        val chart = parseVisual("chart", "type: pie\ntitle: \"גישות\"\nלוגית | 20 | #007AFF\nמקודדת | 30%\nפרגמטית | 50\nשבור | אין מספר") as Visual.Chart
        assertTrue(chart.pie)
        assertEquals("גישות", chart.title)
        assertEquals(listOf(20.0, 30.0, 50.0), chart.rows.map { it.value })
        assertEquals(0x007AFFL, chart.rows[0].color)
        assertNull(parseVisual("chart", "title: ריק\nאין | כלום"))
    }

    @Test
    fun flow_unifiesShortenedNamesAndLayersBranches() {
        // Pocket's own output: the model wrote "הבעת רגש (פחד/הפתעה)" then "הבעת רגש"; the two are one node.
        val flow = parseVisual(
            "flow",
            "title: אבולוציה\nתגובה פיזיולוגית -> הבעת רגש (פחד/הפתעה)\nהבעת רגש -> ביטוי כנות\nהבעת רגש -> סמן העצמה",
        ) as Visual.Flow
        assertEquals(listOf(listOf("תגובה פיזיולוגית"), listOf("הבעת רגש (פחד/הפתעה)"), listOf("ביטוי כנות", "סמן העצמה")), flow.layers)
        // A cycle still ends.
        assertEquals(2, (parseVisual("flow", "A -> B\nB -> A") as Visual.Flow).layers.flatten().size)
    }

    @Test
    fun tree_and_timeline() {
        val tree = parseVisual("tree", "start::מהו המוקד?\n- תיאוריה => t\n- שטח => e\n\nt::סקירה\nהשוואת מודלים.\n\ne::ראיונות") as Visual.Tree
        assertEquals("start", tree.start)
        assertEquals(listOf("תיאוריה" to "t", "שטח" to "e"), tree.nodes.getValue("start").choices)
        assertEquals("השוואת מודלים.", tree.nodes.getValue("t").body)

        val timeline = parseVisual("timeline", "שבועיים | גיבוש | בחירת מאמרים\nסוף הסמסטר | הגשה") as Visual.Timeline
        assertEquals(Visual.Timeline.Event("סוף הסמסטר", "הגשה", ""), timeline.events[1])
    }

    @Test
    fun parseMarkdown_turnsVisualFencesIntoGraphicsAndDropsBrokenOnes() {
        val blocks = parseMarkdown("## א\n```dibe:chart\nX | 1\n```\n```dibe:chart\nbroken\n```\n```\ncode\n```")
        assertEquals(3, blocks.size)
        assertTrue(blocks[1] is MdBlock.Graphic)
        assertTrue(blocks[2] is MdBlock.Code)
    }

    @Test
    fun tree_readsHebrewIds() {
        val tree = parseVisual("tree", "התחלה::לבחור?\n- כן => אישור\n\nאישור::ממשיכים") as Visual.Tree
        assertEquals(listOf("כן" to "אישור"), tree.nodes.getValue("התחלה").choices)
    }

    @Test
    fun flow_labelsParsed() {
        val flow = parseVisual("flow", "Q? -> [yes] A\nQ? → [no] B\nA -> Done") as Visual.Flow
        assertEquals(
            listOf(FlowEdge("Q?", "A", "yes", false), FlowEdge("Q?", "B", "no", false), FlowEdge("A", "Done", "", false)),
            flow.edges,
        )
    }

    @Test
    fun flow_splitPutsBothTargetsInTheNextLayer() {
        val flow = parseVisual("flow", "Q? -> [yes] A\nQ? -> [no] B") as Visual.Flow
        assertEquals(listOf(listOf("Q?"), listOf("A", "B")), flow.layers)
    }

    @Test
    fun flow_backEdgeFlaggedAndLeavesLayers() {
        val flow = parseVisual("flow", "A -> B\nB -> [again] A\nB -> C") as Visual.Flow
        assertEquals(FlowEdge("B", "A", "again", true), flow.edges[1])
        assertEquals(listOf(listOf("A"), listOf("B"), listOf("C")), flow.layers)
        assertEquals(listOf("↩ again: A"), flow.backNotes("B"))
        assertEquals("**F**\n1. A\n2. B\n  - ↩ again: A\n3. C", visualsAsMarkdown("```dibe:flow\ntitle: F\nA -> B\nB -> [again] A\nB -> C\n```"))
    }

    @Test
    fun flow_oldUnlabeledTwoNodeFlowStillParses() {
        val flow = parseVisual("flow", "Step one -> Step two -> Step three\nX -> Y") as Visual.Flow
        assertEquals(listOf(listOf("Step one", "X"), listOf("Step two", "Y"), listOf("Step three")), flow.layers)
        assertEquals(listOf(listOf("א"), listOf("ב")), (parseVisual("flow", "א -> ב") as Visual.Flow).layers)
        assertEquals("1. Q?\n2. yes: A · no: B", visualsAsMarkdown("```dibe:flow\nQ? -> [yes] A\nQ? -> [no] B\n```"))
    }

    @Test
    fun legacyComparisonFences_becomeMarkdownTables() {
        assertEquals("**ח**\n\n| A | B |\n| --- | --- |\n| 1 | 2 |", legacyTables("```dibe:compare\ntitle: ח\nA | B\n1 | 2\n```"))
        // Neighbouring text is kept apart; the model's own separator and empty rows go, empty cells stay.
        assertEquals(
            "לפני\n\n|  | B |\n| --- | --- |\n| x \\| y |  |\n| - | - |\n\nאחרי",
            legacyTables("לפני\n```dibe:table\nafter: ח\ntitle: \"\"\n| | B |\n|---|---|\n| x \\| y | | extra |\n| | |\n- | -\n```\nאחרי"),
        )
        assertEquals("a\n\nb", legacyTables("a\n\n```dibe-compare\ntitle: ריק\n```\n\nb").replace(Regex("\n{3,}"), "\n\n"))
        // Still streaming, or quoted inside a code block: left alone.
        val open = "```dibe:compare\nA | B\n1 | 2"
        assertEquals(open, legacyTables(open))
        val quoted = "````\n```dibe:compare\nA | B\n````"
        assertEquals(quoted, legacyTables(quoted))
        val pipes = "| a |\r\n|---|\r\n"
        assertEquals(pipes, legacyTables(pipes))
        assertNull(parseVisual("compare", "A | B\n1 | 2"))
    }

    @Test
    fun legacyComparisons_areDrawnAsTablesEverywhere_notAsVisuals() {
        val markdown = "```dibe:compare\nA | B\n1 | 2\n```"
        assertTrue(parseMarkdown(markdown).single() is MdBlock.Table)
        val (marked, visuals) = extractVisuals(markdown)
        assertTrue(visuals.isEmpty())
        assertTrue(app.dibe.android.export.parseMarkdown(marked).single() is app.dibe.android.export.Block.Table)
    }

    @Test
    fun extractVisuals_leavesAMarkerParagraphTheExportsDrawIn() {
        val (marked, visuals) = extractVisuals("## א\nטקסט\n```dibe:chart\nX | 1\n```\n```dibe:chart\nbroken\n```\n## ב")
        assertEquals(1, visuals.size)
        val blocks = app.dibe.android.export.parseMarkdown(marked)
        // Heading, paragraph, the marker paragraph, heading: the broken block leaves nothing.
        assertEquals(4, blocks.size)
        val marker = (blocks[2] as app.dibe.android.export.Block.Paragraph).runs.joinToString("") { it.text }
        assertEquals(visuals[0], visualAt(marker, visuals))
        assertNull(visualAt("טקסט", visuals))
    }

    @Test
    fun visualsAsMarkdown_writesThemOutForExports() {
        val text = visualsAsMarkdown("לפני\n```dibe:chart\ntype: pie\ntitle: ח\nא | 1\nב | 3\n```\nאחרי")
        assertEquals("לפני\n**ח**\n- א: 1 (25%)\n- ב: 3 (75%)\nאחרי", text)
    }
}
