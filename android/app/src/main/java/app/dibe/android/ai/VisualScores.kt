package app.dibe.android.ai

import android.util.Log
import app.dibe.android.data.jsTrim
import app.dibe.android.ui.transcript.Visual
import app.dibe.android.ui.transcript.parseVisual
import app.dibe.android.ui.transcript.tableAt
import app.dibe.android.ui.transcript.visualKind

/** An answer with its score line taken out; [scores] is null when it had none. */
data class Scored(val text: String, val scores: Map<VisualKind, Int>?)

private val scoreLine = Regex("""^\s*<!--\s*visuals:([^>]*?)-->[ \t]*\n?""", RegexOption.IGNORE_CASE)
private val scorePair = Regex("""(table|bar|pie|flow|timeline|tree)\s*[:=]?\s*(\d+)""", RegexOption.IGNORE_CASE)
private val anyFence = Regex("""^\s*`{3,}.*$""")
private val closingFence = Regex("""^\s*`{3,}\s*$""")
private val pieType = Regex("""(?im)^\s*type\s*:\s*(pie|donut)\b""")
private val afterLine = Regex("""^\s*after\s*:\s*(.*)$""", RegexOption.IGNORE_CASE)

/** A visual found in an answer: lines [start] until [end] (exclusive); [body] is what its parser reads. Not [closed]: cut off, or still being written. */
private class Block(val kind: VisualKind, val start: Int, val end: Int, val body: String, val closed: Boolean)

private fun kindOf(fence: String, body: String): VisualKind? = when (fence) {
    "chart" -> if (pieType.containsMatchIn(body)) VisualKind.PIE else VisualKind.BAR
    "flow", "flowchart" -> VisualKind.FLOW
    "timeline" -> VisualKind.TIMELINE
    "tree" -> VisualKind.TREE
    else -> null
}

private fun isTableLine(line: String) = line.trimStart().startsWith("|")

/**
 * Every visual in [lines]: `dibe:` fences, closed or not, and Markdown tables, the ones [tableAt] finds
 * for the screen. Other code fences are skipped whole, so a table quoted in code is not one. While
 * streaming (not [final]) the `|` lines at the end are a table still being written (it then needs no
 * separator yet).
 */
private fun blocks(lines: List<String>, final: Boolean): List<Block> {
    val found = mutableListOf<Block>()
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        if (anyFence.matches(line)) {
            val fence = visualKind(line)
            var end = i + 1
            while (end < lines.size && !closingFence.matches(lines[end])) end++
            val closed = end < lines.size
            val body = lines.subList(i + 1, end).joinToString("\n")
            val kind = fence?.let { kindOf(it, body) }
            if (kind != null) found += Block(kind, i, if (closed) end + 1 else end, body, closed)
            i = end + 1
            continue
        }
        val growing = !final && (i until lines.size).all { isTableLine(lines[it]) }
        val end = if (growing) lines.size else tableAt(lines, i)?.second
        if (end != null) found += Block(VisualKind.TABLE, i, end, lines.subList(i, end).joinToString("\n"), !growing)
        i = end ?: (i + 1)
    }
    return found
}

/** Whether a visual of [kind] holds enough to be worth drawing; [body] is its fence's body or the table's lines. */
fun meetsMinimum(kind: VisualKind, body: String): Boolean {
    if (kind == VisualKind.TABLE) {
        val table = tableAt(body.lines(), 0)?.first ?: return false
        return table.header.size >= 2 && table.rows.size >= 2
    }
    return when (val visual = parseVisual(if (kind == VisualKind.BAR || kind == VisualKind.PIE) "chart" else kind.id, body)) {
        is Visual.Chart -> visual.rows.size >= 2
        is Visual.Flow -> visual.layers.sumOf { it.size } >= 3
        is Visual.Timeline -> visual.events.size >= 3
        is Visual.Tree -> visual.nodes.values.sumOf { it.choices.size } >= 2
        null -> false
    }
}

/** [lines] without the [cut] blocks, and without the blank line each removal would leave doubled. */
private fun without(lines: List<String>, cut: List<Block>): String {
    val out = mutableListOf<String>()
    var removed = false
    lines.forEachIndexed { i, line ->
        when {
            cut.any { i in it.start until it.end } -> removed = true
            removed && line.isBlank() && out.lastOrNull().isNullOrBlank() -> Unit
            else -> {
                removed = false
                out += line
            }
        }
    }
    return out.joinToString("\n")
}

/**
 * [answer] without its score line, and without every visual of a kind scored 5 or less, failing its
 * minimum, or after the first of its kind. No score line on a [final] answer fails every kind. While
 * streaming (not [final]) a half-written score line hides everything, and a fence or failing table
 * still open at the end is cut, so nothing flashes and then vanishes.
 */
fun applyScores(answer: String, final: Boolean): Scored {
    val line = scoreLine.find(answer)
    if (line == null && !final) {
        val start = answer.trimStart()
        if ("<!--".startsWith(start) || (start.startsWith("<!--") && "-->" !in start)) return Scored("", null)
    }
    val scores = line?.groupValues?.get(1)?.let { pairs ->
        scorePair.findAll(pairs).associate { VisualKind.valueOf(it.groupValues[1].uppercase()) to it.groupValues[2].toInt() }
    }
    if (final) Log.d("VisualScores", "visual scores $scores")
    val lines = (line?.let { answer.substring(it.range.last + 1) } ?: answer).lines()
    val kept = mutableSetOf<VisualKind>()
    val cut = blocks(lines, final).filterNot { block ->
        val passes = (scores?.get(block.kind) ?: 0) > 5
        // A fence still open is cut whatever its kind: half a block would show as raw code.
        if (!final && !block.closed) return@filterNot passes && block.kind == VisualKind.TABLE
        (passes && block.kind !in kept && meetsMinimum(block.kind, block.body)).also { if (it) kept += block.kind }
    }
    return Scored(without(lines, cut).jsTrim(), scores)
}

/**
 * [summary] with the one visual of [kind] that [answer] holds (the manual "Add a chart"), placed at the
 * end of the section its `after:` line names, else at the end. Null when the answer holds none of that
 * kind, or its visual fails the minimum.
 */
fun insertManualVisual(summary: String, answer: String, kind: VisualKind): String? {
    val lines = answer.lines()
    val after = lines.firstNotNullOfOrNull { afterLine.matchEntire(it)?.groupValues?.get(1) }.orEmpty()
    val block = blocks(lines.filter { afterLine.matchEntire(it) == null }, final = true).firstOrNull { it.closed && it.kind == kind }
    if (block == null || !meetsMinimum(kind, block.body)) return null
    val visual = if (kind == VisualKind.TABLE) block.body.lines() else listOf("```dibe:${if (kind == VisualKind.BAR || kind == VisualKind.PIE) "chart" else kind.id}") + block.body.lines() + "```"
    val target = summary.trimEnd().lines().toMutableList()
    val at = sectionEnd(target, plain(after)) ?: target.size
    target.addAll(at, listOf("") + visual + "")
    return target.joinToString("\n").replace(Regex("\n{3,}"), "\n\n").trim()
}

/** A `#` heading, or a line that is only bold (`**Key points:**`), which models often write instead. */
private val heading = Regex("""^\s{0,3}(?:#{1,6}\s+(.*?)\s*#*|\*\*([^*]+?)\*\*\s*:?|__([^_]+?)__\s*:?)\s*$""")

private fun plain(text: String) = text.replace(Regex("""[*_`#]"""), "").trim().removeSuffix(":").trim().lowercase()

/** The line index just before the heading after the one matching [after], or null. */
private fun sectionEnd(lines: List<String>, after: String): Int? {
    if (after.isEmpty()) return null
    val start = lines.indexOfFirst { line ->
        heading.matchEntire(line)?.groupValues?.drop(1)?.joinToString("")?.let(::plain)?.let { it.isNotEmpty() && (it == after || it.contains(after) || after.contains(it)) } == true
    }
    if (start < 0) return null
    var end = start + 1
    while (end < lines.size && heading.matchEntire(lines[end]) == null) end++
    return end
}
