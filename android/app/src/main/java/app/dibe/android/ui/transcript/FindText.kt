@file:OptIn(ExperimentalFoundationApi::class)

package app.dibe.android.ui.transcript

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.node.Ref
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import app.dibe.android.ui.theme.DibeColors

/**
 * One request to bring [match] into view. Each is its own object, never equal to another, so asking
 * again for the same match works even when the last scroll to it was cut short.
 */
internal class Reveal(val match: Match)

/**
 * Find's paint over the texts a screen shows; [Match.segment] is a text's place among them. [reveal]
 * is a move still owed by the [FindText] that holds its match, which then calls [onRevealed].
 */
internal class FindHighlights(
    matches: List<Match>,
    private val current: Int,
    colors: DibeColors,
    val reveal: Reveal? = null,
    val onRevealed: () -> Unit = {},
) {
    private val all = SpanStyle(background = colors.find, color = colors.onFind)
    private val active = SpanStyle(background = colors.findActive, color = colors.onFindActive)
    private val bySegment = matches.withIndex().groupBy { it.value.segment }

    fun mark(text: AnnotatedString, segment: Int): AnnotatedString {
        val found = bySegment[segment] ?: return text
        return AnnotatedString.Builder(text).apply {
            for ((index, match) in found) addStyle(if (index == current) active else all, match.start, match.end)
        }.toAnnotatedString()
    }
}

/** A [Text], number [segment] among those find searched: painted, and brought into view when it is asked to be. */
@Composable
internal fun FindText(
    text: AnnotatedString,
    segment: Int,
    find: FindHighlights?,
    modifier: Modifier = Modifier,
    style: TextStyle = LocalTextStyle.current,
    color: Color = Color.Unspecified,
) {
    val requester = remember { BringIntoViewRequester() }
    val layout = remember { Ref<TextLayoutResult>() }
    val target = find?.reveal?.takeIf { it.match.segment == segment }
    if (target != null) {
        val density = LocalDensity.current
        LaunchedEffect(target) {
            withFrameNanos {} // a text composed just now is laid out within this frame
            layout.value?.let { result ->
                val box = result.getBoundingBox(target.match.start.coerceIn(0, maxOf(result.layoutInput.text.length - 1, 0)))
                // Room around it: the bottom of the page fades out, and a wide table scrolls sideways.
                requester.bringIntoView(
                    with(density) { Rect(box.left - 24.dp.toPx(), box.top - 48.dp.toPx(), box.right + 24.dp.toPx(), box.bottom + 96.dp.toPx()) },
                )
            }
            find.onRevealed()
        }
    }
    Text(
        find?.mark(text, segment) ?: text,
        // Last, so the box above is measured from the text itself, inside any padding.
        modifier.bringIntoViewRequester(requester),
        color = color,
        style = style,
        onTextLayout = { layout.value = it },
    )
}
