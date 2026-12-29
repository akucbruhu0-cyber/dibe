package app.dibe.android.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same cases as desktop visual-scores.test.ts. */
class VisualScoresTest {
    private val flow = "```dibe:flow\ntitle: F\nA -> B\nB -> C\n```"
    private val table = "| Item | Cost |\n| --- | --- |\n| A | 1 |\n| B | 2 |"
    private fun line(table: Int = 1, bar: Int = 1, pie: Int = 1, flow: Int = 1, timeline: Int = 1, tree: Int = 1) =
        "<!-- visuals: table $table, bar $bar, pie $pie, flow $flow, timeline $timeline, tree $tree -->\n"

    @Test
    fun stripsTheScoreLine() {
        val scored = applyScores("${line(flow = 7)}## Overview\nText.", final = true)
        assertEquals("## Overview\nText.", scored.text)
        assertEquals(7, scored.scores!![VisualKind.FLOW])
        assertEquals(1, scored.scores!![VisualKind.TABLE])
    }

    @Test
    fun dropsFlowAt4_keepsFlowAt7() {
        val body = "Before.\n\n$flow\n\nAfter."
        assertEquals("Before.\n\nAfter.", applyScores(line(flow = 4) + body, final = true).text)
        assertEquals(body, applyScores(line(flow = 7) + body, final = true).text)
    }

    @Test
    fun pieAndBarFromType() {
        val pie = "```dibe:chart\ntype: pie\nA | 60\nB | 40\n```"
        val bar = "```dibe:chart\ntype: bar\nA | 60\nB | 40\n```"
        assertEquals(pie, applyScores(line(pie = 8, bar = 2) + pie, final = true).text)
        assertEquals("", applyScores(line(pie = 8, bar = 2) + bar, final = true).text)
        assertEquals(bar, applyScores(line(pie = 2, bar = 8) + bar, final = true).text)
        // A chart with no type is a bar chart.
        assertEquals("", applyScores(line(pie = 8, bar = 2) + "```dibe:chart\nA | 60\nB | 40\n```", final = true).text)
    }

    @Test
    fun tableDroppedAt5_keptAt6() {
        val body = "Costs:\n\n$table\n\nDone."
        assertEquals("Costs:\n\nDone.", applyScores(line(table = 5) + body, final = true).text)
        assertEquals(body, applyScores(line(table = 6) + body, final = true).text)
    }

    @Test
    fun secondBlockOfAKindDropped() {
        val second = "```dibe:flow\nX -> Y\nY -> Z\n```"
        assertEquals("One.\n\n$flow\n\nTwo.", applyScores(line(flow = 9) + "One.\n\n$flow\n\nTwo.\n\n$second", final = true).text)
    }

    @Test
    fun missingLineAndFinal_noVisualsOrTables() {
        val scored = applyScores("Intro.\n\n$table\n\n$flow\n\nEnd.", final = true)
        assertNull(scored.scores)
        assertEquals("Intro.\n\nEnd.", scored.text)
    }

    @Test
    fun halfLineStreaming_isEmpty() {
        assertEquals("", applyScores("<!-- visuals: tab", final = false).text)
        assertEquals("", applyScores("<!", final = false).text)
        assertEquals("", applyScores("", final = false).text)
        assertEquals("Hi", applyScores("${line()}Hi", final = false).text)
    }

    @Test
    fun openTrailingFenceStreaming_isHidden() {
        assertEquals("Text.", applyScores("${line(flow = 9)}Text.\n\n```dibe:flow\nA -> B", final = false).text)
        // An open table of a failing kind goes too; one of a passing kind keeps growing.
        assertEquals("Text.", applyScores("${line(table = 2)}Text.\n\n| a | b |", final = false).text)
        assertEquals("Text.\n\n| a | b |", applyScores("${line(table = 8)}Text.\n\n| a | b |", final = false).text)
    }

    @Test
    fun flowWith2NodesDroppedEvenAtScore9() {
        assertEquals("", applyScores(line(flow = 9) + "```dibe:flow\nA -> B\n```", final = true).text)
    }

    @Test
    fun timelineWith2EventsDropped() {
        assertEquals("", applyScores(line(timeline = 9) + "```dibe:timeline\nW1 | A\nW2 | B\n```", final = true).text)
        val three = "```dibe:timeline\nW1 | A\nW2 | B\nW3 | C\n```"
        assertEquals(three, applyScores(line(timeline = 9) + three, final = true).text)
    }

    @Test
    fun aTableQuotedInCodeIsNotATable() {
        val code = "```\n$table\n```"
        assertEquals(code, applyScores(code, final = true).text)
    }

    @Test
    fun minimums() {
        assertTrue(meetsMinimum(VisualKind.TREE, "start::Q?\n- A => a\n- B => b\n\na::A\n\nb::B"))
        assertTrue(!meetsMinimum(VisualKind.TREE, "start::Q?\n- A => a\n\na::A"))
        assertTrue(!meetsMinimum(VisualKind.TABLE, "| A | B |\n| --- | --- |\n| 1 | 2 |"))
        assertTrue(!meetsMinimum(VisualKind.TABLE, "| A |\n| --- |\n| 1 |\n| 2 |"))
        assertTrue(meetsMinimum(VisualKind.TABLE, table))
    }

    private val summary = "Intro.\n\n## Budget\n\nMoney talk.\n\n## Next\n\n- Ship"

    @Test
    fun insertedUnderMatchingHeading() {
        val merged = insertManualVisual(summary, "after: Budget\n```dibe:chart\ntype: pie\ntitle: Split\nA | 60\nB | 40\n```", VisualKind.PIE)!!
        assertEquals("Intro.\n\n## Budget\n\nMoney talk.\n\n```dibe:chart\ntype: pie\ntitle: Split\nA | 60\nB | 40\n```\n\n## Next\n\n- Ship", merged)
    }

    @Test
    fun unmatchedHeadingAppended() {
        val merged = insertManualVisual(summary, "after: Nowhere\n$flow".replace("A -> B", "A -> B\nC -> D"), VisualKind.FLOW)!!
        assertTrue(merged.startsWith(summary))
        assertTrue(merged.endsWith("\n\n```dibe:flow\ntitle: F\nA -> B\nC -> D\nB -> C\n```"))
        // `after:` written inside the fence, as the old format had it, still places it and leaves the fence.
        val inside = insertManualVisual("**Budget:**\n\nText.\n\n**Next**\n\n- One", "```dibe:flow\nafter: Budget\nA -> B\nB -> C\n```", VisualKind.FLOW)!!
        assertTrue(inside.indexOf("```dibe:flow") < inside.indexOf("**Next**") && "after:" !in inside)
    }

    @Test
    fun pieWith1SliceIsNull() {
        assertNull(insertManualVisual(summary, "after: Budget\n```dibe:chart\ntype: pie\nA | 60\n```", VisualKind.PIE))
        // Another kind than asked for, or nothing at all.
        assertNull(insertManualVisual(summary, "after: Budget\n```dibe:chart\ntype: bar\nA | 60\nB | 1\n```", VisualKind.PIE))
        assertNull(insertManualVisual(summary, "", VisualKind.PIE))
    }

    @Test
    fun tableKindWithATableIsInserted() {
        val merged = insertManualVisual(summary, "after: Next\n$table", VisualKind.TABLE)!!
        assertEquals("$summary\n\n$table", merged)
    }

    // Where this file and visual-scores.ts had drifted apart.

    @Test
    fun aTableEndingTheAnswerIsJudgedLikeAnyOther() {
        assertEquals("Costs:\n\n$table", applyScores(line(table = 6) + "Costs:\n\n$table", final = true).text)
        assertEquals("Costs:", applyScores(line(table = 5) + "Costs:\n\n$table", final = true).text)
    }

    @Test
    fun everyTableTheScreenDrawsIsJudged() {
        val bare = "Item | Cost\n--- | ---\nA | 1\nB | 2"
        val short = "| Item | Cost |\n|:-:|:-:|\n| A | 1 |\n| B | 2 |"
        for (written in listOf(bare, short)) {
            assertEquals("Costs:\n\nDone.", applyScores(line(table = 5) + "Costs:\n\n$written\n\nDone.", final = true).text)
            assertEquals("Costs:\n\n$written\n\nDone.", applyScores(line(table = 6) + "Costs:\n\n$written\n\nDone.", final = true).text)
            assertEquals("$summary\n\n$written", insertManualVisual(summary, "after: Next\n$written", VisualKind.TABLE))
        }
        // An escaped pipe is part of its cell, not a second column.
        assertTrue(!meetsMinimum(VisualKind.TABLE, "| A \\| B |\n| --- |\n| 1 |\n| 2 |"))
    }

    @Test
    fun aFenceTheModelNeverClosedIsJudgedToo() {
        val cut = "```dibe:flow\nA -> B\nB -> C"
        assertEquals("Text.", applyScores("${line(flow = 2)}Text.\n\n$cut", final = true).text)
        assertEquals("Text.\n\n$cut", applyScores("${line(flow = 9)}Text.\n\n$cut", final = true).text)
        assertNull(insertManualVisual(summary, cut, VisualKind.FLOW))
    }

    @Test
    fun removingABlockKeepsTheParagraphsAroundItApart() {
        assertEquals("A.\n\nB.", applyScores("${line()}A.\n$flow\n\nB.", final = true).text)
        assertEquals("A.\n\nB.", applyScores("${line()}A.\n\n$flow\n\n\nB.", final = true).text)
        assertEquals("B.", applyScores("${line()}$flow\n\n\nB.", final = true).text)
    }

    @Test
    fun theVisualAskedForIsFoundBehindAnother() {
        val pie = "```dibe:chart\ntype: pie\nA | 60\nB | 40\n```"
        assertEquals("$summary\n\n$pie", insertManualVisual(summary, "after: Next\n$table\n\n$pie", VisualKind.PIE))
    }
}
