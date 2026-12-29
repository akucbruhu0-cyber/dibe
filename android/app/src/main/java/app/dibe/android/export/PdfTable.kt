package app.dibe.android.export

import android.graphics.Canvas

/**
 * Breaking a PDF table across pages. Rows move whole to the next page under a repeated header; only a
 * row too tall to sit under that header on one page is divided, each of its cells between its own lines.
 */

/** Points above and below the text of a cell. */
internal const val CELL_PAD = 4

/**
 * A row ready to draw from its own top-left corner. [lines] holds, for each cell, the bottom of every
 * text line from the top of its text. [frame] draws the shading and rules for a given height, and
 * [text] one cell's whole text, starting [CELL_PAD] down.
 */
internal class PdfRow(val lines: List<IntArray>, val frame: (Canvas, Float) -> Unit, val text: (Canvas, Int) -> Unit) {
    val height = lines.maxOf { it.last() } + 2 * CELL_PAD
}

/**
 * Column widths filling [total], for PDF and Word: in proportion to each column's longest text
 * ([longest], in characters), within the desktop's limits, so that none is starved.
 */
internal fun columnWidths(longest: List<Int>, total: Float): List<Float> {
    val weights = longest.map { it.coerceIn(10, 40) }
    return weights.map { total * it / weights.sum() }
}

/** The room a table has on an empty page. */
private val PdfWriter.Pages.room get() = bottom - PdfWriter.MARGIN

/** A header that would take half of every page is not repeated. */
private fun PdfWriter.Pages.repeated(header: PdfRow) = header.takeIf { it.height <= room / 2 }

/** Whether [row] can be whole on a page that carries [header]. */
private fun PdfWriter.Pages.fitsUnder(row: PdfRow, header: PdfRow?) = row.height <= room - (header?.height ?: 0)

/** The height a table needs to start on a page: its header with the first row, or with a line of one to be divided. */
internal fun PdfWriter.Pages.tableStart(header: PdfRow, first: PdfRow?): Float {
    if (first == null) return header.height.toFloat()
    val whole = fitsUnder(first, header)
    return (header.height + if (whole) first.height else first.lines.maxOf { it.first() } + 2 * CELL_PAD).toFloat()
}

internal fun PdfWriter.Pages.table(header: PdfRow, rows: List<PdfRow>) {
    // The header never ends a page alone: it moves on with the first row.
    keep(tableStart(header, rows.firstOrNull()))
    place(header, null)
    val repeated = repeated(header)
    for (row in rows) {
        if (row.height > space && fitsUnder(row, repeated)) continuePage(repeated)
        place(row, repeated)
    }
}

private fun PdfWriter.Pages.continuePage(header: PdfRow?) {
    newPage()
    if (header != null) place(header, null)
}

/** [row] from here, over as many pages as it needs. Each fresh page takes at least a line, so this ends. */
private fun PdfWriter.Pages.place(row: PdfRow, header: PdfRow?) {
    var from = row.lines.map { 0 }
    while (true) {
        var to = row.lines.mapIndexed { cell, bottoms -> fitLines(bottoms, from[cell], space - 2 * CELL_PAD) }
        if (to == from) {
            if (y > PdfWriter.MARGIN + (header?.height ?: 0)) {
                continuePage(header)
                continue
            }
            // A single line taller than the page is clipped to it.
            to = row.lines.mapIndexed { cell, bottoms -> minOf(from[cell] + 1, bottoms.size) }
        }
        slice(row, from, to)
        from = to
        if (row.lines.indices.all { from[it] == row.lines[it].size }) return
        continuePage(header)
    }
}

/** Lines [from] until [to] of each cell, as one piece of the row. */
private fun PdfWriter.Pages.slice(row: PdfRow, from: List<Int>, to: List<Int>) {
    fun top(cell: Int) = if (from[cell] == 0) 0 else row.lines[cell][from[cell] - 1]
    val taken = row.lines.indices.map { if (to[it] > from[it]) row.lines[it][to[it] - 1] - top(it) else 0 }
    val height = minOf((taken.max() + 2 * CELL_PAD).toFloat(), space)
    val y0 = y
    val width = contentWidth
    draw { canvas ->
        canvas.save()
        canvas.translate(PdfWriter.MARGIN, y0)
        row.frame(canvas, height)
        taken.forEachIndexed { cell, lines ->
            if (lines == 0) return@forEachIndexed
            canvas.save()
            canvas.clipRect(0f, CELL_PAD.toFloat(), width, minOf(CELL_PAD + lines.toFloat(), height))
            canvas.translate(0f, -top(cell).toFloat())
            row.text(canvas, cell)
            canvas.restore()
        }
        canvas.restore()
    }
    y += height
}
