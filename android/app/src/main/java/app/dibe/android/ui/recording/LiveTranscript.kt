package app.dibe.android.ui.recording

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowDownward
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.dibe.android.R
import app.dibe.android.data.Segment
import app.dibe.android.ui.components.ClockFamily
import app.dibe.android.ui.components.EaseOutStrong
import app.dibe.android.ui.components.liveWordText
import app.dibe.android.ui.theme.LocalDibeColors
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import app.dibe.android.ui.components.LocalReducedMotion
import app.dibe.android.ui.components.formatClock
import app.dibe.android.ui.components.glass
import app.dibe.android.ui.transcript.isRtlText
import kotlinx.coroutines.launch

private const val PARTIAL_KEY = "partial"

/**
 * The transcript as it is spoken: every line in ink, the newest word of the line still forming in
 * the glow until the next word arrives.
 *
 * Laid out in reverse, newest at index 0: while the reader is at the live edge the list stays
 * pinned to it for free; once they scroll up, the keyed lines hold still and a pill offers the way
 * back.
 */
@Composable
fun LiveTranscript(finals: List<Segment>, partial: String?, emptyText: String, modifier: Modifier = Modifier) {
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val reduced = LocalReducedMotion.current
    val forming = partial?.takeIf { it.isNotBlank() }
    // The list keeps its place by the key of the first visible line, so a new line at index 0 would
    // land out of view: while the reader is at the live edge, follow it explicitly.
    var pinned by remember { mutableStateOf(true) }
    LaunchedEffect(listState) {
        snapshotFlow { listState.isScrollInProgress }.collect { scrolling -> if (!scrolling) pinned = !listState.canScrollBackward }
    }
    LaunchedEffect(finals.size, forming) { if (pinned) listState.scrollToItem(0) }

    Box(modifier) {
        if (finals.isEmpty() && forming == null) {
            Text(
                emptyText,
                Modifier.align(Alignment.TopStart).padding(horizontal = 20.dp, vertical = 16.dp),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        // Long-press selects words to copy, across the lines on screen; the times stay out of it.
        SelectionContainer {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),
                reverseLayout = true,
                // Short transcripts start at the top like a page, not at the bottom like a chat.
                verticalArrangement = Arrangement.Top,
                contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 96.dp),
            ) {
                if (forming != null) {
                    item(key = PARTIAL_KEY) { FormingLine(forming, reduced) }
                }
                items(count = finals.size, key = { finals.size - 1 - it }) { position ->
                    val segment = finals[finals.size - 1 - position]
                    Line(formatClock(segment.start * 10), AnnotatedString(segment.text.trim()))
                }
            }
        }

        AnimatedVisibility(
            visible = !pinned,
            modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 12.dp),
            enter = fadeIn(tween(160)) + slideInVertically(tween(200, easing = EaseOutStrong)) { it / 2 },
            exit = fadeOut(tween(120)) + slideOutVertically(tween(120)) { it / 2 },
        ) {
            Surface(
                onClick = { scope.launch { listState.animateScrollToItem(0) } },
                modifier = Modifier.minimumInteractiveComponentSize().glass(CircleShape, strong = true),
                shape = CircleShape,
                color = Color.Transparent,
            ) {
                Row(Modifier.padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.ArrowDownward, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(R.string.rec_jump_to_live), style = MaterialTheme.typography.labelMedium)
                }
            }
        }
    }
}

/**
 * The line still being heard: ink, with its newest word in the glow until the next one arrives.
 * Each new word fades in over 320ms as it lands.
 */
@Composable
private fun FormingLine(text: String, reduced: Boolean) {
    val words = remember(text) { text.trim().split(Regex("\\s+")).size }
    val land = remember { Animatable(1f) }
    LaunchedEffect(words) {
        if (!reduced) {
            land.snapTo(0f)
            land.animateTo(1f, tween(320, easing = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)))
        }
    }
    // A span's brush spans the whole paragraph, so the gradient repeats every ~word width: any word, anywhere
    // on the line, shows all three colours.
    val period = with(LocalDensity.current) { 56.dp.toPx() }
    val brush = Brush.linearGradient(LocalDibeColors.current.liveWord, Offset.Zero, Offset(period, 0f), TileMode.Mirror)
    Line(null, liveWordText(text, brush, land.value))
}

/**
 * A timed line: the time hangs at the start, wrapped text aligns under the words. The line takes the
 * direction of its own words, so Hebrew reads right to left (time on the right) even in an English UI.
 */
@Composable
private fun Line(time: String?, text: AnnotatedString) {
    val direction = if (isRtlText(text.text)) LayoutDirection.Rtl else LayoutDirection.Ltr
    CompositionLocalProvider(LocalLayoutDirection provides direction) { TimedRow(time, text) }
}

@Composable
private fun TimedRow(time: String?, text: AnnotatedString) {
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
        DisableSelection {
            Text(
                time.orEmpty(),
                Modifier.width(52.dp).padding(top = 4.dp),
                style = MaterialTheme.typography.labelSmall,
                fontFamily = ClockFamily,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Justify)
    }
}
