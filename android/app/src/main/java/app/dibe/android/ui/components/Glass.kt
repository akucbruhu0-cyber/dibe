package app.dibe.android.ui.components

import android.os.Build
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.IconButtonColors
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SwitchColors
import androidx.compose.material3.SwitchDefaults
import androidx.compose.ui.graphics.lerp
import androidx.compose.material3.TopAppBarColors
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.addOutline
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.dibe.android.ui.theme.LocalDibeColors

/** The paper behind every screen: the one full-bleed colour. */
@Composable
fun ShellBackground(modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    val colors = LocalDibeColors.current
    Box(modifier.fillMaxSize().background(Brush.verticalGradient(listOf(colors.shellFrom, colors.shellTo))), content = content)
}

/** Pocket's layered hairline shadow, tinted green: a floating card's lift without a heavy drop. */
@Composable
fun Modifier.softShadow(shape: Shape, elevation: Dp = 6.dp): Modifier {
    val tint = LocalDibeColors.current.shadow
    // No hard shadows: depth comes from pastel steps, so the lift stays a whisper.
    return shadow(elevation, shape, clip = false, ambientColor = tint.copy(alpha = 0.18f), spotColor = tint.copy(alpha = 0.12f))
}

/** The 1px ring that goes with [softShadow]. */
@Composable
fun hairlineBorder(): BorderStroke = BorderStroke(1.dp, LocalDibeColors.current.hairline)

/**
 * Translucent white with a bright 1dp edge and a soft shadow, for what floats over content.
 * No backdrop blur: RenderEffect blurs a view's own pixels, not what is behind it, so the honest
 * fallback is translucency plus the edge. [strong] is the denser glass for busy backdrops.
 */
@Composable
fun Modifier.glass(shape: Shape, strong: Boolean = false): Modifier {
    val colors = LocalDibeColors.current
    return softShadow(shape, 8.dp)
        .background(if (strong) colors.glassStrong else colors.glass, shape)
        .border(1.dp, colors.glassBorder, shape)
}

/** A 0→1 phase that loops every [millis], or null (static) under reduced motion. */
@Composable
private fun loopingPhase(millis: Int, label: String): State<Float>? =
    if (LocalReducedMotion.current) null
    else rememberInfiniteTransition(label = label).animateFloat(0f, 1f, infiniteRepeatable(tween(millis, easing = LinearEasing)), label = label)

/**
 * The AI glow: the one sign that the machine is working on [content] right now. A ring of the five
 * glow colours, blurred 16dp and 3dp proud of [shape], turning slowly (11s) and breathing (4.2s:
 * 0.55 to 0.9, scale to 1.02). Keep it composed for as long as the element lives and flip [active]:
 * it comes up in 320ms and, when the work ends, fades out over 900ms and the element is quiet again.
 * [fill] paints the element's own surface under the content, for text blocks that have none.
 * Blur needs API 31; below it a soft radial gradient stands in. Still under reduced motion. One per screen.
 */
@Composable
fun GlowBehind(
    modifier: Modifier = Modifier,
    shape: Shape = CircleShape,
    active: Boolean = true,
    fill: Color? = null,
    content: @Composable () -> Unit,
) {
    val colors = LocalDibeColors.current
    val on by animateFloatAsState(
        if (active) 1f else 0f,
        tween(if (active) 320 else 900, easing = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)),
        label = "glowOn",
    )
    val spread = 22.dp
    val outset = 3.dp
    Box(modifier) {
        if (on > 0f) {
            val reduced = LocalReducedMotion.current
            val drift = loopingPhase(11_000, "glowDrift")
            val breath = if (reduced) null else rememberInfiniteTransition(label = "glowBreath").animateFloat(
                0f, 1f, infiniteRepeatable(tween(2100, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "glowBreath",
            )
            Box(
                Modifier
                    .matchParentSize()
                    // Grows the layer by [spread] on each side so the blur has room and is never cut.
                    .layout { measurable, constraints ->
                        val pad = spread.roundToPx()
                        val placeable = measurable.measure(Constraints.fixed(constraints.maxWidth + 2 * pad, constraints.maxHeight + 2 * pad))
                        layout(constraints.maxWidth, constraints.maxHeight) { placeable.place(-pad, -pad) }
                    }
                    .then(if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Modifier.blur(16.dp, BlurredEdgeTreatment.Unbounded) else Modifier)
                    .graphicsLayer {
                        val b = breath?.value ?: 0.5f
                        alpha = on * colors.glowAlpha / 0.75f * (if (reduced) 0.7f else 0.55f + 0.35f * b)
                        scaleX = 1f + 0.02f * b
                        scaleY = 1f + 0.02f * b
                    }
                    .drawBehind {
                        val pad = (spread - outset).toPx()
                        val inner = Size(size.width - 2 * pad, size.height - 2 * pad)
                        val middle = Offset(inner.width / 2, inner.height / 2)
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            val path = Path().apply { addOutline(shape.createOutline(inner, layoutDirection, this@drawBehind)) }
                            translate(pad, pad) {
                                clipPath(path) {
                                    rotate(360f * (drift?.value ?: 0f), middle) {
                                        drawCircle(Brush.sweepGradient(colors.glow, middle), radius = inner.maxDimension, center = middle)
                                    }
                                }
                            }
                        } else {
                            drawRect(
                                Brush.radialGradient(
                                    listOf(colors.glow[2], colors.glow[1].copy(alpha = 0.6f), Color.Transparent),
                                    center = center,
                                    radius = size.maxDimension / 2,
                                ),
                            )
                        }
                    },
            )
        }
        if (fill != null) Box(Modifier.matchParentSize().background(fill, shape))
        content()
    }
}

/**
 * The newest live word, painted with the glow (violet, pink, amber) until the next word arrives,
 * fading in as it lands. Everything before it stays ink.
 */
fun liveWordText(text: String, brush: Brush, alpha: Float): AnnotatedString {
    val trimmed = text.trimEnd()
    // The newest word, not a mark: "..." after it must not take the glow from it.
    val tokens = Regex("\\S+").findAll(trimmed).toList()
    val word = tokens.lastOrNull { token -> token.value.any { it.isLetterOrDigit() } } ?: return AnnotatedString(trimmed)
    val start = word.range.first
    return buildAnnotatedString {
        append(trimmed.substring(0, start))
        withStyle(SpanStyle(brush = brush, alpha = alpha)) { append(trimmed.substring(start)) }
    }
}

/**
 * Pocket's scroll edge: content scrolling down under the bottom of a list softens into it. On API 31+
 * the strip shows a blurred copy of the content (Pocket's 4px backdrop blur), faded in down the
 * strip; under it everything fades out. Older phones get the fade alone. Give the content at least
 * [height] of bottom padding so its last row can scroll clear of it.
 */
@Composable
fun Modifier.bottomFade(height: Dp = 72.dp): Modifier {
    val blurred = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) rememberGraphicsLayer() else null
    return graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen).drawWithContent {
        val edge = height.toPx().coerceAtMost(size.height)
        val top = size.height - edge
        // Where the blurred copy is fully opaque, the sharp content is not drawn at all.
        val solid = top + edge * 0.55f
        if (blurred == null) {
            drawContent()
        } else {
            clipRect(bottom = solid) { this@drawWithContent.drawContent() }
            blurred.renderEffect = BlurEffect(4.dp.toPx(), 4.dp.toPx(), TileMode.Clamp)
            blurred.record { this@drawWithContent.drawContent() }
            drawContext.canvas.saveLayer(Rect(0f, top, size.width, size.height), Paint())
            drawLayer(blurred)
            drawRect(
                Brush.verticalGradient(listOf(Color.Transparent, Color.Black), startY = top, endY = solid),
                topLeft = Offset(0f, top),
                size = Size(size.width, edge),
                blendMode = BlendMode.DstIn,
            )
            drawContext.canvas.restore()
        }
        drawRect(
            Brush.verticalGradient(listOf(Color.Black, Color.Transparent), startY = top, endY = size.height),
            blendMode = BlendMode.DstIn,
        )
    }
}

/** Every other button: a white pill with a mint ring and dark-green label (9.1:1). */
@Composable
fun pastelButtonColors(): ButtonColors = MaterialTheme.colorScheme.let {
    ButtonDefaults.outlinedButtonColors(containerColor = it.surface, contentColor = it.onPrimaryContainer)
}

/** The pastel fill is only 1.16:1 against the white page, so a faint green edge keeps the pill's shape readable. */
@Composable
fun pastelBorder(): BorderStroke = BorderStroke(1.5.dp, LocalDibeColors.current.pillRing)

/** Switches a shade lighter than the strong green: the "on" track stays at 3.4:1 on white (UI components need 3:1). */
@Composable
fun dibeSwitchColors(): SwitchColors = MaterialTheme.colorScheme.let {
    val track = lerp(it.primary, it.primaryContainer, 0.25f)
    SwitchDefaults.colors(checkedTrackColor = track, checkedBorderColor = track)
}

/** The main button: forest, filled. */
@Composable
fun pillButtonColors(): ButtonColors = LocalDibeColors.current.let {
    ButtonDefaults.buttonColors(containerColor = it.pillDark, contentColor = it.onPillDark)
}

/** The record button once pressed: red, because it is the recording. Nothing else is red. */
@Composable
fun liveButtonColors(): ButtonColors = LocalDibeColors.current.let {
    ButtonDefaults.buttonColors(containerColor = it.live, contentColor = Color.White)
}

@Composable
fun liveIconButtonColors(): IconButtonColors = LocalDibeColors.current.let {
    IconButtonDefaults.filledIconButtonColors(containerColor = it.live, contentColor = Color.White)
}

@Composable
fun pillIconButtonColors(): IconButtonColors = LocalDibeColors.current.let {
    IconButtonDefaults.filledIconButtonColors(containerColor = it.pillDark, contentColor = it.onPillDark)
}

/** Top bars sit on the shell; once content scrolls under them they take its top colour. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun shellBarColors(): TopAppBarColors =
    TopAppBarDefaults.topAppBarColors(containerColor = Color.Transparent, scrolledContainerColor = LocalDibeColors.current.shellFrom)
