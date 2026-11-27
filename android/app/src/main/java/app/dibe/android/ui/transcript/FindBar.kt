@file:OptIn(ExperimentalMaterial3Api::class)

package app.dibe.android.ui.transcript

import android.view.KeyEvent
import android.view.View
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.input.selectAll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextDirection
import app.dibe.android.R
import app.dibe.android.ui.components.shellBarColors

/** Which match is current, and the one move of the view each new query or step is owed. Text arriving owes none. */
@Stable
internal class FindCursor {
    var moves by mutableIntStateOf(0)
        private set
    private var index by mutableIntStateOf(0)
    private var owed = false

    /** The current match among [count]; the list can shrink under it while a line is still being heard. */
    fun current(count: Int) = index.coerceIn(0, maxOf(count - 1, 0))

    fun restart() {
        index = 0
        owe()
    }

    fun step(by: Int, count: Int) {
        if (count == 0) return
        index = (current(count) + by).mod(count)
        owe()
    }

    /** The match to bring into view, handed out once per move; null also when that move had nothing to show. */
    fun takeTarget(count: Int): Int? {
        if (!owed) return null
        owed = false
        return if (count == 0) null else current(count)
    }

    private fun owe() {
        owed = true
        moves++
    }
}

/** One screen's find bar: whether it is open, what is typed, and where it stands among the matches. */
@Stable
internal class FindState(val query: TextFieldState, opened: MutableState<Boolean>) {
    var open by opened
        private set
    /** Counts the requests to open, so a bar already open takes the focus again. */
    var requests by mutableIntStateOf(0)
        private set
    val cursor = FindCursor()
    /** What is searched for: nothing while the bar is closed. */
    val needle: String get() = if (open) query.text.toString() else ""

    fun show() {
        open = true
        requests++
    }

    fun hide() {
        open = false
        query.clearText()
    }
}

@Composable
internal fun rememberFindState(): FindState {
    val query = rememberTextFieldState()
    val opened = rememberSaveable { mutableStateOf(false) }
    val state = remember { FindState(query, opened) }
    LaunchedEffect(state.needle) { state.cursor.restart() }
    return state
}

/**
 * Ctrl+F, heard whether or not anything has the focus. By the key's code, which follows the physical
 * key: on a Hebrew layout that key types another letter.
 */
@Composable
internal fun FindShortcut(onFind: () -> Unit) {
    val view = LocalView.current
    val find by rememberUpdatedState(onFind)
    DisposableEffect(view) {
        val listener = View.OnUnhandledKeyEventListener { _, event ->
            val ours = event.keyCode == KeyEvent.KEYCODE_F && event.hasModifiers(KeyEvent.META_CTRL_ON)
            if (ours && event.action == KeyEvent.ACTION_DOWN) find()
            ours
        }
        view.addOnUnhandledKeyEventListener(listener)
        onDispose { view.removeOnUnhandledKeyEventListener(listener) }
    }
}

/** The find bar, in place of a screen's top bar. It appears at once: from the keyboard it is opened over and over. */
@Composable
internal fun FindTopBar(find: FindState, count: Int) {
    val current = find.cursor.current(count)
    TopAppBar(
        colors = shellBarColors(),
        navigationIcon = {
            IconButton(onClick = find::hide) {
                Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.transcript_close_search))
            }
        },
        title = { FindInput(find, count) },
        actions = {
            if (find.needle.isNotEmpty()) MatchCounter(count, current)
            IconButton(onClick = { find.cursor.step(-1, count) }, enabled = count > 0) {
                Icon(Icons.Outlined.KeyboardArrowUp, contentDescription = stringResource(R.string.transcript_previous_match))
            }
            IconButton(onClick = { find.cursor.step(1, count) }, enabled = count > 0) {
                Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = stringResource(R.string.transcript_next_match))
            }
        },
    )
}

@Composable
private fun FindInput(find: FindState, count: Int) {
    val focus = remember { FocusRequester() }
    val placeholder = stringResource(R.string.transcript_search_placeholder)
    BasicTextField(
        state = find.query,
        modifier = Modifier
            .fillMaxWidth()
            .focusRequester(focus)
            .onPreviewKeyEvent { event ->
                when (event.key) {
                    Key.Enter, Key.NumPadEnter -> {
                        if (event.type == KeyEventType.KeyDown) find.cursor.step(if (event.isShiftPressed) -1 else 1, count)
                        true
                    }
                    // On release: an Escape nobody takes becomes Back, and this one is taken whole.
                    Key.Escape -> {
                        if (event.type == KeyEventType.KeyUp) find.hide()
                        true
                    }
                    else -> false
                }
            }
            .semantics { contentDescription = placeholder },
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface, textDirection = TextDirection.Content),
        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
        lineLimits = TextFieldLineLimits.SingleLine,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        onKeyboardAction = { find.cursor.step(1, count) },
        decorator = { field ->
            Box(contentAlignment = Alignment.CenterStart) {
                if (find.query.text.isEmpty()) {
                    Text(placeholder, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                field()
            }
        },
    )
    LaunchedEffect(find.requests) {
        focus.requestFocus()
        find.query.edit { selectAll() }
    }
}

@Composable
private fun MatchCounter(count: Int, current: Int) {
    val label = if (count == 0) stringResource(R.string.transcript_no_matches) else stringResource(R.string.transcript_match_of, current + 1, count)
    Text(
        if (count == 0) "0/0" else "${current + 1}/$count",
        Modifier.semantics { contentDescription = label },
        // Left to right in a Hebrew interface too: "2/5", never "5/2".
        style = MaterialTheme.typography.labelMedium.copy(textDirection = TextDirection.Ltr),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
