package app.dibe.android.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import app.dibe.android.ui.theme.LocalDibeColors

/**
 * The spark from the logo, DIBE's only AI icon: three four-pointed stars at 1, 0.5 and 0.3, always
 * in spark. Never a five-pointed star, a brain or a robot. Decorative: the label beside it speaks.
 */
@Composable
fun SparkIcon(modifier: Modifier = Modifier) {
    val color = LocalDibeColors.current.spark
    Canvas(modifier.size(24.dp).clearAndSetSemantics {}) {
        val unit = size.minDimension / 24f
        drawPath(star(0f, 9.5f, 14.5f, unit), color)
        drawPath(star(13.5f, 0.5f, 7.25f, unit), color)
        drawPath(star(18.5f, 10f, 4.35f, unit), color)
    }
}

/** The brand book's star (a 24-unit square: tips at the edges, curves pinched to the centre), at [x],[y], [side] units wide. */
private fun star(x: Float, y: Float, side: Float, unit: Float): Path {
    val k = side / 24f * unit
    fun px(v: Float) = (x * unit) + v * k
    fun py(v: Float) = (y * unit) + v * k
    return Path().apply {
        moveTo(px(12f), py(0f))
        cubicTo(px(13f), py(7f), px(17f), py(11f), px(24f), py(12f))
        cubicTo(px(17f), py(13f), px(13f), py(17f), px(12f), py(24f))
        cubicTo(px(11f), py(17f), px(7f), py(13f), px(0f), py(12f))
        cubicTo(px(7f), py(11f), px(11f), py(7f), px(12f), py(0f))
        close()
    }
}
