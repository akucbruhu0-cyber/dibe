package app.dibe.android.ui.transcript

import kotlin.math.roundToInt

/**
 * The visuals a summary carries as fenced blocks, ```` ```dibe:chart ```` and so on: a few `key: value`
 * lines (title, type), then one line per row. Line-based on purpose: a small local model writes it
 * reliably and a cut-off answer still parses. Anything that doesn't read as a visual returns null and
 * the block is simply not shown.
 */
sealed interface Visual {
    val title: String

    data class Chart(override val title: String, val pie: Boolean, val rows: List<Row>) : Visual {
        /** [color] is 0xRRGGBB, or null for the palette's next color. */
        data class Row(val label: String, val value: Double, val color: Long?)
    }

    /**
     * `A -> [label] B` lines (or a chain `A -> B -> C`), laid out top to bottom: each node sits one layer
     * below its deepest parent. An edge [FlowEdge.back] to an earlier step leaves the layers alone.
     */
    data class Flow(override val title: String, val layers: List<List<String>>, val edges: List<FlowEdge> = emptyList()) : Visual

    data class Timeline(override val title: String, val events: List<Event>) : Visual {
        data class Event(val time: String, val title: String, val detail: String)
    }

    /** `id::Title`, an optional body, then `- Choice => id` lines. Starts at `start`, else the first node. */
    data class Tree(override val title: String, val start: String, val nodes: Map<String, Node>) : Visual {
        data class Node(val title: String, val body: String, val choices: List<Pair<String, String>>)
    }
}

/** [from] and [to] are display names; [label] is empty for an unlabeled arrow. */
data class FlowEdge(val from: String, val to: String, val label: String, val back: Boolean)

/** `dibe:chart`, `dibe-chart` → `chart`. */
private val fenceInfo = Regex("""^\s*`{3,}\s*dibe[:-]([a-z]+)\s*$""", RegexOption.IGNORE_CASE)
private val metaLine = Regex("""^\s*(title|type|after)\s*:\s*(.*)$""", RegexOption.IGNORE_CASE)
private val number = Regex("""-?\d+(?:[.,]\d+)?""")
private val hex = Regex("""#?([0-9a-fA-F]{6})""")

fun visualKind(fenceLine: String): String? = fenceInfo.matchEntire(fenceLine)?.groupValues?.get(1)?.lowercase()

fun parseVisual(kind: String, body: String): Visual? {
    val meta = mutableMapOf<String, String>()
    val rows = mutableListOf<String>()
    for (line in body.lines()) {
        if (line.isBlank()) continue
        val m = metaLine.matchEntire(line)
        if (m != null && rows.isEmpty()) meta[m.groupValues[1].lowercase()] = m.groupValues[2].trim()
        else rows += line
    }
    val title = meta["title"].orEmpty().trim('"', ' ')
    return when (kind) {
        "chart" -> chart(title, meta["type"].orEmpty().lowercase(), rows)
        "flow", "flowchart" -> flow(title, rows)
        "timeline" -> timeline(title, rows)
        "tree", "decision-tree" -> tree(title, rows)
        else -> null
    }
}

private fun cells(line: String) = line.trim().trim('|').split('|').map { it.trim() }

private fun chart(title: String, type: String, lines: List<String>): Visual? {
    val rows = lines.mapNotNull { line ->
        val parts = cells(line)
        if (parts.size < 2 || parts[0].isEmpty()) return@mapNotNull null
        val value = number.find(parts[1])?.value?.replace(',', '.')?.toDoubleOrNull() ?: return@mapNotNull null
        val color = parts.getOrNull(2)?.let { hex.matchEntire(it)?.groupValues?.get(1)?.toLong(16) }
        Visual.Chart.Row(parts[0], value, color)
    }.filter { it.value >= 0 }.take(MAX_ROWS)
    if (rows.isEmpty() || rows.all { it.value == 0.0 }) return null
    return Visual.Chart(title, pie = type == "pie" || type == "donut", rows = rows)
}

/** A node's identity without a trailing "(...)": models shorten "Fear (panic)" to "Fear" on its next line. */
private fun nodeKey(name: String) = name.substringBefore(" (").trim().lowercase()

private val edgeLabel = Regex("""^\[([^\]]*)]\s*(.*)$""")

private fun flow(title: String, lines: List<String>): Visual? {
    val names = linkedMapOf<String, String>() // key -> longest spelling seen
    val raw = mutableListOf<Triple<String, String, String>>() // from key, to key, label
    for (line in lines) {
        var previous: String? = null
        line.split("->", "→").forEachIndexed { i, piece ->
            val part = piece.trim().trimStart('-', '•', ' ')
            val labeled = if (i > 0) edgeLabel.matchEntire(part) else null
            val name = labeled?.groupValues?.get(2)?.trim() ?: part
            if (name.isEmpty()) return@forEachIndexed
            names.merge(nodeKey(name), name) { a, b -> if (b.length > a.length) b else a }
            previous?.let { from -> if (from != nodeKey(name)) raw += Triple(from, nodeKey(name), labeled?.groupValues?.get(1)?.trim().orEmpty()) }
            previous = nodeKey(name)
        }
    }
    if (names.size < 2) return null
    val edges = raw.distinct()
    // An edge is back when it closes a cycle in a depth-first walk, nodes and edges in order of appearance.
    val outgoing = edges.withIndex().groupBy { it.value.first }
    val onPath = mutableMapOf<String, Boolean>()
    val back = mutableSetOf<Int>()
    fun visit(node: String) {
        onPath[node] = true
        outgoing[node].orEmpty().forEach { (index, edge) ->
            when (onPath[edge.second]) {
                true -> back += index
                false -> {}
                null -> visit(edge.second)
            }
        }
        onPath[node] = false
    }
    names.keys.forEach { if (it !in onPath) visit(it) }
    // Longest-path layering over forward edges, which form no cycle.
    val layer = names.keys.associateWith { 0 }.toMutableMap()
    repeat(names.size) {
        edges.forEachIndexed { index, (a, b) -> if (index !in back && layer.getValue(b) < layer.getValue(a) + 1) layer[b] = layer.getValue(a) + 1 }
    }
    val layers = names.keys.groupBy { layer.getValue(it) }.toSortedMap().values.map { keys -> keys.map { names.getValue(it) } }
    return Visual.Flow(title, layers, edges.mapIndexed { index, (a, b, label) -> FlowEdge(names.getValue(a), names.getValue(b), label, index in back) })
}

/** The labels of the branches leading into [name]: a caption over its box. */
fun Visual.Flow.branchLabels(name: String): List<String> = edges.filter { !it.back && it.to == name && it.label.isNotEmpty() }.map { it.label }.distinct()

/** `↩ label: target` for each edge from [name] back to an earlier step. */
fun Visual.Flow.backNotes(name: String): List<String> =
    edges.filter { it.back && it.from == name }.map { "↩ " + (if (it.label.isEmpty()) "" else "${it.label}: ") + it.to }

private fun timeline(title: String, lines: List<String>): Visual? {
    val events = lines.mapNotNull { line ->
        val parts = cells(line)
        when {
            parts.size >= 3 -> Visual.Timeline.Event(parts[0], parts[1], parts.drop(2).joinToString(" | "))
            parts.size == 2 -> Visual.Timeline.Event(parts[0], parts[1], "")
            else -> null
        }
    }.take(MAX_ROWS * 2)
    return if (events.isEmpty()) null else Visual.Timeline(title, events)
}

// Ids in any script: a Hebrew summary gets Hebrew ids, and an ASCII-only id dropped the whole tree.
private val nodeLine = Regex("""^\s*([\p{L}\p{N}_-]+)\s*::\s*(.*)$""")
private val choiceLine = Regex("""^\s*[-*]\s*(.+?)\s*=>\s*([\p{L}\p{N}_-]+)\s*$""")

private fun tree(title: String, lines: List<String>): Visual? {
    val nodes = linkedMapOf<String, Visual.Tree.Node>()
    var id: String? = null
    var heading = ""
    val body = mutableListOf<String>()
    val choices = mutableListOf<Pair<String, String>>()
    fun close() {
        id?.let { nodes[it] = Visual.Tree.Node(heading, body.joinToString(" ").trim(), choices.toList()) }
        body.clear(); choices.clear()
    }
    for (line in lines) {
        val node = nodeLine.matchEntire(line)
        val choice = choiceLine.matchEntire(line)
        when {
            node != null -> { close(); id = node.groupValues[1]; heading = node.groupValues[2].trim() }
            choice != null && id != null -> choices += choice.groupValues[1] to choice.groupValues[2]
            line.isNotBlank() && id != null -> body += line.trim()
        }
    }
    close()
    if (nodes.isEmpty() || nodes.values.none { it.choices.isNotEmpty() }) return null
    return Visual.Tree(title, if ("start" in nodes) "start" else nodes.keys.first(), nodes)
}

private const val MAX_ROWS = 8

private val fencedVisual = Regex("""(?m)^[ \t]*`{3,}[ \t]*dibe[:-]([a-zA-Z]+)[ \t]*\n([\s\S]*?)\n[ \t]*`{3,}[ \t]*$""")

/** [markdown] with every visual written out as plain Markdown, for files that can't draw it. */
fun visualsAsMarkdown(markdown: String): String = legacyTables(markdown).replace(fencedVisual) { match ->
    parseVisual(match.groupValues[1].lowercase(), match.groupValues[2])?.asMarkdown().orEmpty()
}

private fun Visual.asMarkdown(): String {
    val lines = mutableListOf<String>()
    if (title.isNotBlank()) lines += "**$title**"
    when (this) {
        is Visual.Chart -> {
            val total = rows.sumOf { it.value }
            rows.forEach { lines += "- ${it.label}: ${plainNumber(it.value)}" + if (pie) " (${(it.value / total * 100).roundToInt()}%)" else "" }
        }
        is Visual.Flow -> layers.forEachIndexed { i, names ->
            lines += "${i + 1}. " + names.joinToString(" · ") { name -> branchLabels(name).let { if (it.isEmpty()) name else "${it.joinToString(" / ")}: $name" } }
            names.forEach { name -> backNotes(name).forEach { lines += "  - $it" } }
        }
        is Visual.Timeline -> events.forEach { lines += "- **${it.time}** ${it.title}" + if (it.detail.isNotBlank()) ": ${it.detail}" else "" }
        is Visual.Tree -> nodes.values.forEach { node ->
            lines += "- **${node.title}**" + if (node.body.isNotBlank()) " ${node.body}" else ""
            node.choices.forEach { (label, target) -> lines += "  - $label → ${nodes[target]?.title ?: target}" }
        }
    }
    return lines.joinToString("\n")
}

private fun plainNumber(value: Double) = if (value % 1.0 == 0.0) value.toLong().toString() else value.toString()

/** The visual's own direction, from its first strong letter: a Hebrew chart in an English UI still reads right to left. */
fun Visual.rtl(): Boolean? {
    val text = title + when (this) {
        is Visual.Chart -> rows.joinToString { it.label }
        is Visual.Flow -> layers.flatten().joinToString()
        is Visual.Timeline -> events.joinToString { it.title }
        is Visual.Tree -> nodes.values.joinToString { it.title }
    }
    return strongRtl(text)
}

/** Private-use marks around an index: no Markdown meaning, never in real text. */
private const val MARK = '\uE000'

/**
 * [markdown] with each visual replaced by a paragraph of its own marker (see [visualAt]), and the
 * visuals in order. Files that draw them keep the summary's headings ranked as one document.
 */
fun extractVisuals(markdown: String): Pair<String, List<Visual>> {
    val visuals = mutableListOf<Visual>()
    val marked = legacyTables(markdown).replace(fencedVisual) { match ->
        val visual = parseVisual(match.groupValues[1].lowercase(), match.groupValues[2]) ?: return@replace ""
        visuals += visual
        "\n\n$MARK${visuals.lastIndex}$MARK\n\n"
    }
    return marked to visuals
}

/** The visual a paragraph of [text] stands for, if it is a marker from [extractVisuals]. */
fun visualAt(text: String, visuals: List<Visual>): Visual? =
    text.trim().takeIf { it.length > 2 && it.first() == MARK && it.last() == MARK }?.drop(1)?.dropLast(1)?.toIntOrNull()?.let(visuals::getOrNull)
