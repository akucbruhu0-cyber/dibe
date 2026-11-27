package app.dibe.android.ui.transcript

import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.IntrinsicMeasurable
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

/** A column is never narrower than [ColumnMin], wraps past [ColumnMax], and is squeezed no further than [ColumnSqueeze]. */
private val ColumnMin = 56.dp
private val ColumnSqueeze = 112.dp
private val ColumnMax = 240.dp

/**
 * Column widths in pixels for a [viewport] this wide, from each column's text on one line ([oneLine])
 * and its longest word ([longestWord]). Room to spare is shared out and too little wraps the wider
 * columns, but none goes below its least width: a table too wide even then keeps those and scrolls.
 */
internal fun fitColumns(oneLine: List<Int>, longestWord: List<Int>, viewport: Int, density: Float): List<Int> {
    fun Dp.pixels() = (value * density).roundToInt()
    val want = oneLine.map { it.coerceIn(ColumnMin.pixels(), ColumnMax.pixels()) }
    val least = want.indices.map { minOf(want[it], maxOf(longestWord[it], ColumnSqueeze.pixels())) }
    val wanted = want.sum()
    val smallest = least.sum()
    val widths = when {
        wanted <= viewport -> want.map { it + ((viewport - wanted).toLong() * it / wanted).toInt() }
        smallest <= viewport -> want.indices.map { least[it] + ((viewport - smallest).toLong() * (want[it] - least[it]) / (wanted - smallest)).toInt() }
        else -> return least
    }
    // The pixels the divisions dropped go to the last column, so the table meets its frame.
    return widths.dropLast(1) + (widths.last() + viewport - widths.sum())
}

/** A Markdown table, in its own direction. A wide one scrolls inside its frame; the page never does. */
@Composable
internal fun TableView(table: MdBlock.Table, modifier: Modifier = Modifier, find: FindHighlights? = null, firstText: Int = 0) {
    val direction = table.rtl?.let { if (it) LayoutDirection.Rtl else LayoutDirection.Ltr } ?: LocalLayoutDirection.current
    val colors = MaterialTheme.colorScheme
    val line = colors.outlineVariant
    // Never justified (narrow columns), and equal-width digits so figures line up down a column.
    val style = MaterialTheme.typography.bodyMedium.copy(textDirection = TextDirection.Content, textAlign = TextAlign.Start, fontFeatureSettings = "tnum")
    val columns = table.header.size
    val all = listOf(table.header) + table.rows
    CompositionLocalProvider(LocalLayoutDirection provides direction) {
        BoxWithConstraints(modifier.clip(MaterialTheme.shapes.extraSmall).border(1.dp, line, MaterialTheme.shapes.extraSmall)) {
            val viewport = constraints.maxWidth
            Layout(
                content = {
                    all.forEachIndexed { r, row ->
                        row.forEachIndexed { c, cell ->
                            FindText(
                                cell, firstText + r * columns + c, find,
                                Modifier
                                    .semantics { collectionItemInfo = CollectionItemInfo(r, 1, c, 1) }
                                    .drawBehind {
                                        if (r == 0) drawRect(colors.primaryContainer)
                                        val width = 1.dp.toPx()
                                        if (r < all.lastIndex) drawLine(line, Offset(0f, size.height), Offset(size.width, size.height), width)
                                        if (c > 0) {
                                            val x = if (layoutDirection == LayoutDirection.Rtl) size.width else 0f
                                            drawLine(line, Offset(x, 0f), Offset(x, size.height), width)
                                        }
                                    }
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                style = if (r == 0) style.copy(fontWeight = FontWeight.SemiBold) else style,
                                color = colors.onSurface,
                            )
                        }
                    }
                },
                modifier = Modifier.horizontalScroll(rememberScrollState()).semantics { collectionInfo = CollectionInfo(all.size, columns) },
            ) { cells, _ ->
                fun widest(c: Int, measure: (IntrinsicMeasurable) -> Int) = all.indices.maxOf { r -> measure(cells[r * columns + c]) }
                val widths = fitColumns(
                    List(columns) { c -> widest(c) { it.maxIntrinsicWidth(Constraints.Infinity) } },
                    List(columns) { c -> widest(c) { it.minIntrinsicWidth(Constraints.Infinity) } },
                    viewport, density,
                )
                val placed = cells.chunked(columns).map { row ->
                    // Every cell of a row is as tall as its tallest, so the lines between them meet.
                    val height = row.indices.maxOf { row[it].minIntrinsicHeight(widths[it]) }
                    row.mapIndexed { c, cell -> cell.measure(Constraints.fixed(widths[c], height)) }
                }
                layout(widths.sum(), placed.sumOf { it.first().height }) {
                    var y = 0
                    for (row in placed) {
                        var x = 0
                        for (cell in row) {
                            // Mirrored in a right-to-left table: the first column sits on the right.
                            cell.placeRelative(x, y)
                            x += cell.width
                        }
                        y += row.first().height
                    }
                }
            }
        }
    }
}
