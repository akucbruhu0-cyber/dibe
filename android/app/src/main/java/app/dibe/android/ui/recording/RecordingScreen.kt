package app.dibe.android.ui.recording

import app.dibe.android.ui.components.pastelBorder
import app.dibe.android.ui.components.pastelButtonColors
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import app.dibe.android.R
import app.dibe.android.app
import app.dibe.android.data.Segment
import app.dibe.android.service.Problem
import app.dibe.android.service.RecordingPhase
import app.dibe.android.service.RecordingState
import app.dibe.android.ui.components.AttachmentRow
import app.dibe.android.ui.components.ClockFamily
import app.dibe.android.ui.components.GlowBehind
import app.dibe.android.ui.components.LevelMeter
import app.dibe.android.ui.components.NoticeBanner
import app.dibe.android.ui.components.ProblemCard
import app.dibe.android.ui.components.PulseDot
import app.dibe.android.ui.components.formatClock
import app.dibe.android.ui.components.glass
import app.dibe.android.ui.components.hairlineBorder
import app.dibe.android.ui.components.liveButtonColors
import app.dibe.android.ui.components.shellBarColors
import app.dibe.android.ui.settings.isReady
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import app.dibe.android.ui.components.softShadow
import app.dibe.android.ui.components.message
import app.dibe.android.ui.theme.LocalDibeColors
import app.dibe.android.ui.theme.DibeTheme
import app.dibe.android.ui.transcript.FindShortcut
import app.dibe.android.ui.transcript.FindTopBar
import app.dibe.android.ui.transcript.rememberFindState

/**
 * The live recording. Leaving it keeps the recording going (the bubble follows the user around);
 * the saved transcript opens on its own once the recording is stopped (see AppRoot).
 */
@Composable
fun RecordingScreen(onBack: () -> Unit, onOpenModels: () -> Unit) {
    val sessions = LocalContext.current.app.sessions
    val state by sessions.recording.collectAsStateWithLifecycle()
    val settings by LocalContext.current.app.settings.settings.collectAsStateWithLifecycle()
    // Re-checked once resumed: `onBack` ignores a screen still animating in or out.
    val lifecycleState by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    // Nothing running and nothing to report (a stale route, a discarded take): nothing to show.
    LaunchedEffect(state.phase, state.error, state.savedId, lifecycleState) {
        if (state.phase == RecordingPhase.IDLE && state.error == null && state.savedId == null) onBack()
    }
    RecordingContent(
        state = state,
        onBack = onBack,
        onPauseResume = { if (state.phase == RecordingPhase.PAUSED) sessions.resume() else sessions.pause() },
        onStop = sessions::stop,
        onOpenModels = onOpenModels,
        onClose = {
            sessions.clearResults()
            onBack()
        },
        // The lesson's slides can be added while it runs: they wait, then move into its project. Not
        // while STARTING: only from RECORDING on does a waiting file belong to this recording.
        attachments = {
            val added = state.phase in setOf(RecordingPhase.RECORDING, RecordingPhase.PAUSED, RecordingPhase.FINISHING)
            if (added && settings.ai.isReady()) {
                AttachmentRow(null, Modifier.heightIn(max = 168.dp).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 4.dp))
            }
        },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RecordingContent(
    state: RecordingState,
    onBack: () -> Unit,
    onPauseResume: () -> Unit,
    onStop: () -> Unit,
    onOpenModels: () -> Unit,
    onClose: () -> Unit,
    attachments: @Composable () -> Unit = {},
) {
    val haptics = LocalHapticFeedback.current
    val paused = state.phase == RecordingPhase.PAUSED
    val finishing = state.phase == RecordingPhase.FINISHING
    val running = state.phase == RecordingPhase.RECORDING || paused
    val failed = state.phase == RecordingPhase.IDLE && state.error != null
    val find = rememberFindState()
    val searching = find.open && !failed
    val matches = rememberLiveMatches(state.finals, state.partial, find.needle)
    BackHandler(enabled = searching, onBack = find::hide)
    FindShortcut { if (!failed) find.show() }

    Scaffold(
        containerColor = Color.Transparent,
        topBar = {
            if (searching) FindTopBar(find, matches.size)
            else TopAppBar(
                title = { StatusLine(state.phase) },
                navigationIcon = {
                    IconButton(onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.rec_back)) }
                },
                actions = {
                    if (!failed) IconButton(find::show) { Icon(Icons.Outlined.Search, stringResource(R.string.transcript_search)) }
                },
                colors = shellBarColors(),
            )
        },
        bottomBar = {
            if (!failed) {
                // The controls float over the live text: frosted glass, quiet. The glow belongs to the words.
                Box(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 16.dp, vertical = 16.dp)) {
                    Row(
                        Modifier.fillMaxWidth().glass(CircleShape).padding(8.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedButton(
                            onClick = onPauseResume,
                            enabled = running,
                            modifier = Modifier.weight(1f).height(56.dp),
                            colors = pastelButtonColors(),
                            border = pastelBorder(),
                        ) {
                            Icon(if (paused) Icons.Rounded.PlayArrow else Icons.Rounded.Pause, null, Modifier.size(20.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(stringResource(if (paused) R.string.rec_resume else R.string.rec_pause))
                        }
                        Button(
                            onClick = {
                                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                onStop()
                            },
                            enabled = running,
                            modifier = Modifier.weight(1f).height(56.dp),
                            // Pressed, the record button is red: it is the recording.
                            colors = liveButtonColors(),
                        ) {
                            if (finishing) {
                                CircularProgressIndicator(Modifier.size(18.dp), color = LocalContentColor.current, strokeWidth = 2.dp)
                            } else {
                                Icon(Icons.Rounded.Stop, null, Modifier.size(20.dp))
                            }
                            Spacer(Modifier.width(8.dp))
                            Text(stringResource(if (finishing) R.string.rec_finishing else R.string.rec_stop))
                        }
                    }
                }
            } else {
                Row(Modifier.fillMaxWidth().navigationBarsPadding().padding(20.dp)) {
                    OutlinedButton(
                        onClose,
                        Modifier.fillMaxWidth().height(56.dp).softShadow(CircleShape, 2.dp),
                        colors = pastelButtonColors(),
                        border = pastelBorder(),
                    ) {
                        Text(stringResource(R.string.rec_close))
                    }
                }
            }
        },
    ) { padding ->
        // While searching the keyboard is up: a match must not be shown behind it.
        Column(Modifier.fillMaxSize().padding(padding).then(if (searching) Modifier.consumeWindowInsets(padding).imePadding() else Modifier)) {
            // Held to both edges: the running clock at the start, the live sound at the end.
            Row(
                Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, top = 8.dp, bottom = 20.dp).alpha(if (paused) 0.5f else 1f),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    formatClock(state.elapsedMs),
                    style = MaterialTheme.typography.displaySmall,
                    fontFamily = ClockFamily,
                    fontWeight = FontWeight.Medium,
                    color = if (state.phase == RecordingPhase.RECORDING) LocalDibeColors.current.live else MaterialTheme.colorScheme.onSurface,
                )
                LevelMeter(if (running && !paused) state.level else 0f, color = MaterialTheme.colorScheme.primary, barWidth = 4.dp, maxHeight = 34.dp)
            }
            val warning = state.warning
            AnimatedVisibility(warning != null && !failed) {
                if (warning != null) NoticeBanner(stringResource(warning.message()), Modifier.padding(horizontal = 20.dp).padding(bottom = 12.dp))
            }
            if (failed) {
                ProblemCard(state.error, onOpenModels, Modifier.padding(horizontal = 20.dp), detail = state.errorDetail)
            } else {
                val empty = stringResource(
                    when {
                        state.warning == Problem.MODEL_NOT_LIVE -> R.string.rec_empty_after_stop
                        state.phase == RecordingPhase.STARTING -> R.string.rec_empty_starting
                        else -> R.string.rec_empty_listening
                    },
                )
                // Live and AI at once: the words come in from the microphone and the model writes them,
                // so the text block is what glows.
                GlowBehind(
                    Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp).padding(bottom = 4.dp),
                    shape = MaterialTheme.shapes.large,
                    active = state.phase == RecordingPhase.RECORDING,
                    fill = MaterialTheme.colorScheme.surface,
                ) {
                    LiveTranscript(
                        state.finals, state.partial, empty, Modifier.fillMaxSize().clip(MaterialTheme.shapes.large),
                        matches, find.cursor,
                    )
                }
                attachments()
            }
        }
    }
}

/** The screen's one live region: the state in words, beside a dot that never carries it alone. */
@Composable
private fun StatusLine(phase: RecordingPhase) {
    val text = stringResource(
        when (phase) {
            RecordingPhase.STARTING -> R.string.rec_status_starting
            RecordingPhase.PAUSED -> R.string.rec_status_paused
            RecordingPhase.FINISHING -> R.string.rec_status_finishing
            RecordingPhase.IDLE -> R.string.rec_status_stopped
            RecordingPhase.RECORDING -> R.string.rec_status_recording
        },
    )
    Row(Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, verticalAlignment = Alignment.CenterVertically) {
        PulseDot(
            if (phase == RecordingPhase.RECORDING) LocalDibeColors.current.live else MaterialTheme.colorScheme.onSurfaceVariant,
            pulsing = phase == RecordingPhase.RECORDING,
        )
        Spacer(Modifier.width(8.dp))
        Text(text, style = MaterialTheme.typography.titleSmall)
    }
}

@Preview(showBackground = true, heightDp = 760)
@Composable
private fun RecordingPreview() {
    DibeTheme {
        RecordingContent(
            RecordingState(
                phase = RecordingPhase.RECORDING,
                elapsedMs = 83_000,
                level = 0.5f,
                finals = listOf(Segment(0, 420, "Thanks everyone for joining today."), Segment(420, 910, "Let's start with the roadmap.")),
                partial = "The first thing on the list is",
                warning = Problem.CAPTURE_SILENT,
            ),
            {}, {}, {}, {}, {},
        )
    }
}
