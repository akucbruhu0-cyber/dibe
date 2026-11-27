package app.dibe.android.ui.components

import android.content.Context
import android.provider.Settings
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** True when the system "Remove animations" setting is on. Provided once at the root. */
val LocalReducedMotion = staticCompositionLocalOf { false }

fun Context.prefersReducedMotion(): Boolean =
    Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

/** The desktop's strong ease-out: moves at once, so the UI reads as responsive. */
val EaseOutStrong = CubicBezierEasing(0.23f, 1f, 0.32f, 1f)

/**
 * The live dot: a ring widens 2.6x and fades every 1.4s (ease-out) while [pulsing]. Under reduced
 * motion the dot stays, without its ring. Red means recording; pass a muted colour when paused.
 */
@Composable
fun PulseDot(color: Color, modifier: Modifier = Modifier, pulsing: Boolean = true, size: Dp = 10.dp) {
    val ring = if (pulsing && !LocalReducedMotion.current) {
        rememberInfiniteTransition(label = "pulse").animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(1400, easing = LinearOutSlowInEasing)),
            label = "pulseRing",
        )
    } else {
        null
    }
    Box(
        modifier
            .size(size)
            .drawBehind {
                ring?.let {
                    val radius = this.size.minDimension / 2
                    drawCircle(color.copy(alpha = 0.9f * (1 - it.value)), radius * (1 + 1.6f * it.value), style = Stroke(2.dp.toPx()))
                }
                drawCircle(color)
            },
    )
}
