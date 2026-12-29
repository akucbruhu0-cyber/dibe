package app.dibe.android.ui.transcript

import app.dibe.android.data.jsTrim

/**
 * GFM-style tables, read by both Markdown parsers (the screen's and the exports'), and the old
 * comparison fences turned into them. The desktop follows the same rules.
 */

/** Cells as written, inline marks included; every row has exactly [header]'s count. */
data class MdTable(val header: List<String>, val rows: List<List<String>>) {
    /** The table's own direction, from its first strong letter; null when it has none. */
    val rtl: Boolean? get() = strongRtl((listOf(header) + rows).joinToString(" ") { it.joinToString(" ") })
}

private val separatorLine = Regex("""^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$""")
private val unescapedPipe = Regex("""(?<!\\)\|""")

private fun tableCells(line: String): List<String> {
    var text = line.jsTrim().removePrefix("|")
    if (text.endsWith("|") && !text.endsWith("\\|")) text = text.dropLast(1)
    return text.split(unescapedPipe).map { it.replace("\\|", "|").jsTrim() }
}

private fun List<String>.fitted(count: Int) = List(count) { getOrElse(it) { "" } }

/**
 * The table starting at [lines]`[at]` and the index of the first line after it, or null. The caller
 * keeps track of code fences: nothing inside one is a table.
 */
fun tableAt(lines: List<String>, at: Int): Pair<MdTable, Int>? {
    val head = lines[at]
    val separator = lines.getOrNull(at + 1) ?: return null
    if ('|' !in head || '|' !in separator || !separatorLine.matches(separator)) return null
    val header = tableCells(head)
    if (header.size != tableCells(separator).size) return null
    var end = at + 2
    while (end < lines.size && '|' in lines[end] && lines[end].isNotBlank() && !lines[end].trimStart().startsWith("```")) end++
    return MdTable(header, lines.subList(at + 2, end).map { tableCells(it).fitted(header.size) }) to end
}

private val legacyMeta = Regex("""^\s*(title|type|after)\s*:\s*(.*)$""", RegexOption.IGNORE_CASE)
private val ruledLine = Regex("""^[\s|:-]+$""")

/** The Markdown lines for the body of a `dibe:compare` or `dibe:table` block; none when it has no rows. */
private fun legacyTable(body: List<String>): List<String> {
    var title = ""
    val lines = mutableListOf<String>()
    for (line in body) {
        if (line.isBlank()) continue
        val meta = legacyMeta.matchEntire(line.jsTrim())
        if (meta == null || lines.isNotEmpty()) lines += line
        else if (meta.groupValues[1].equals("title", ignoreCase = true)) title = meta.groupValues[2].trim('"', ' ')
    }
    val rows = lines.filterIndexed { i, line -> i != 1 || !ruledLine.matches(line) }
        .map(::tableCells)
        .filter { row -> row.any { it.isNotEmpty() } }
    if (rows.isEmpty()) return emptyList()
    val count = rows[0].size
    fun write(cells: List<String>) = cells.joinToString(" | ", "| ", " |") { it.replace("|", "\\|") }
    val table = listOf(write(rows[0]), write(List(count) { "---" })) + rows.drop(1).map { write(it.fitted(count)) }
    return if (title.isEmpty()) table else listOf("**$title**", "") + table
}

/**
 * [markdown] with every closed comparison fence of older summaries written as a Markdown table. Stored
 * text is never rewritten: this runs when it is read. Anything else comes back exactly as it was.
 */
fun legacyTables(markdown: String): String {
    val lines = markdown.split("\n")
    val out = mutableListOf<String>()
    var fenced = false
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        if (!fenced && visualKind(line).let { it == "compare" || it == "table" }) {
            val end = (i + 1 until lines.size).firstOrNull { lines[it].trimStart().startsWith("```") }
            if (end != null && lines[end].trim().all { it == '`' }) {
                val table = legacyTable(lines.subList(i + 1, end))
                // A blank line on each side, so the table never merges with the text around it.
                if (out.lastOrNull()?.isNotBlank() == true) out += ""
                out += table
                i = end + 1
                if (table.isNotEmpty() && lines.getOrNull(i)?.isNotBlank() == true) out += ""
                continue
            }
        }
        if (line.trimStart().startsWith("```")) fenced = !fenced
        out += line
        i++
    }
    return out.joinToString("\n")
}
