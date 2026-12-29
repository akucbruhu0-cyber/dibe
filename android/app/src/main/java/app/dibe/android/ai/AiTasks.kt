package app.dibe.android.ai

import android.util.Log
import androidx.annotation.StringRes
import app.dibe.android.R
import app.dibe.android.data.AiThreadEntry
import app.dibe.android.data.ReadAttachments
import app.dibe.android.data.TranscriptStore
import app.dibe.android.ui.settings.aiErrorText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.IOException

/** One project's AI work in flight, and how the last run ended. Errors are string resources. */
data class AiTaskState(
    val summarizing: Boolean = false,
    @StringRes val summaryError: Int? = null,
    /** The question whose answer is on its way. */
    val asking: String? = null,
    @StringRes val askError: Int? = null,
    val failedQuestion: String? = null,
    val addingVisual: Boolean = false,
    val visualResult: AddVisualResult? = null,
)

enum class AddVisualResult { ADDED, NO_DATA, FAILED }

/** Something a screen showing project [id] should say once: a [message], or attached files a request went without. */
data class AiNotice(val id: String, @StringRes val message: Int? = null, val skipped: List<String> = emptyList())

/**
 * Summaries, questions and added charts, run in the app's scope rather than a screen's: closing the
 * transcript screen cancelled its viewModelScope and with it the summary being written. State is keyed
 * by project id and follows renames ([TranscriptStore.currentId]); results are saved through the store,
 * which follows them too. Each result is saved before the state that ends its run, so a screen that
 * rereads the record when the state changes shows it.
 */
class AiTasks(
    private val store: TranscriptStore,
    private val ai: AiClient,
    private val settings: () -> AiSettings,
    private val attachments: suspend (id: String, platform: AiPlatform) -> ReadAttachments,
    /** After a summary is saved: the app names a project that still has its default name. */
    private val afterSummary: suspend (id: String) -> Unit = {},
    private val language: () -> String,
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default),
) {
    private val _state = MutableStateFlow<Map<String, AiTaskState>>(emptyMap())
    val state: StateFlow<Map<String, AiTaskState>> = _state.asStateFlow()

    private val _notices = MutableSharedFlow<AiNotice>(extraBufferCapacity = 16)
    val notices: SharedFlow<AiNotice> = _notices.asSharedFlow()

    private class SummaryRun(val id: String, val job: Job, val requested: Boolean)

    private val summaries = mutableListOf<SummaryRun>()

    init {
        // A rename moves the folder: carry the state over to the new id.
        store.entries.onEach { _state.update { map -> map.mapKeys { (id) -> current(id) } } }.launchIn(scope)
    }

    fun stateOf(id: String): AiTaskState = _state.value[current(id)] ?: AiTaskState()

    private fun current(id: String) = store.currentId(id) ?: id

    private fun change(id: String, transform: (AiTaskState) -> AiTaskState) =
        _state.update { map -> map + (current(id) to transform(map[current(id)] ?: AiTaskState())) }

    /** [preset] differs from the saved one only for this run; a custom prompt is kept for its own preset. */
    fun summarize(id: String, preset: String) {
        startSummary(id, requested = true) { saved -> if (preset == saved.preset) saved else saved.copy(preset = preset, prompt = "") }
    }

    /**
     * The summary that follows a transcription, over when this returns. One the user asked for goes
     * first: it replaces this one, and this one does not start beside it. A failure only logs, as
     * nobody asked.
     */
    suspend fun autoSummarize(id: String) {
        startSummary(id, requested = false) { it }?.join()
    }

    private fun startSummary(id: String, requested: Boolean, choose: (AiSettings) -> AiSettings): Job? = synchronized(summaries) {
        val previous = running(id)
        if (!requested && previous.any { it.requested }) return null
        val job = scope.launch {
            // The run it replaces ends first, so its own ending cannot clear this one's progress.
            previous.forEach { it.job.cancelAndJoin() }
            change(id) { it.copy(summarizing = true, summaryError = null) }
            try {
                val record = store.read(id) ?: return@launch
                val chosen = choose(settings())
                val summary = ai.summarize(record, chosen, language(), files = files(id, chosen.platform))
                store.update(id) { it.copy(summary = summary) }
                // A (re)summary also names a project that still has the app's name; after a transcription that runs anyway.
                if (requested) scope.launch { afterSummary(current(id)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "summary failed", e)
                if (!requested) return@launch
                if (e is IOException) {
                    _notices.emit(AiNotice(current(id), R.string.transcript_save_failed))
                } else {
                    change(id) { it.copy(summaryError = aiErrorText((e as? AiException)?.kind)) }
                }
            } finally {
                change(id) { it.copy(summarizing = false) }
            }
        }
        val run = SummaryRun(id, job, requested)
        summaries += run
        job.invokeOnCompletion { synchronized(summaries) { summaries -= run } }
        job
    }

    /** The runs of one project, by whatever id it had when each started. Call it under the [summaries] lock. */
    private fun running(id: String) = summaries.filter { current(it.id) == current(id) }

    fun cancel(id: String) = synchronized(summaries) { running(id).forEach { it.job.cancel() } }

    fun ask(id: String, question: String) {
        val text = question.trim()
        if (text.isEmpty() || stateOf(id).asking != null) return
        change(id) { it.copy(asking = text, askError = null, failedQuestion = null) }
        scope.launch {
            try {
                val record = store.read(id) ?: return@launch
                val chosen = settings()
                val answer = ai.ask(record, text, chosen, language(), files = files(id, chosen.platform))
                store.update(id) { it.copy(thread = it.thread.orEmpty() + AiThreadEntry(text, answer)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = if (e is AiException) aiErrorText(e.kind) else if (e is IOException) R.string.transcript_save_failed else aiErrorText(null)
                change(id) { it.copy(askError = message, failedQuestion = text) }
            } finally {
                change(id) { it.copy(asking = null) }
            }
        }
    }

    /** The manual "Add a chart": no score threshold (the user asked), but the minimums stand. */
    fun addVisual(id: String, kind: VisualKind, request: String) {
        if (stateOf(id).addingVisual) return
        change(id) { it.copy(addingVisual = true, visualResult = null) }
        scope.launch {
            var result = AddVisualResult.FAILED
            try {
                val record = store.read(id) ?: return@launch
                val summary = record.summary ?: return@launch
                val answer = ai.addVisual(record, summary, kind, request.trim(), settings(), language())
                // Into the summary as it is now: it may have been rewritten while the model was drawing.
                result = store.locked(id) { folder, now ->
                    val merged = insertManualVisual(now.summary.orEmpty(), answer, kind) ?: return@locked AddVisualResult.NO_DATA
                    store.write(folder, now.copy(summary = merged))
                    AddVisualResult.ADDED
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "adding a visual failed", e)
            } finally {
                if (result == AddVisualResult.FAILED) _notices.tryEmit(AiNotice(current(id), R.string.add_visual_failed))
                change(id) { it.copy(addingVisual = false, visualResult = result) }
            }
        }
    }

    /** Clears an outcome the screen has shown. */
    fun clearVisualResult(id: String) = change(id) { it.copy(visualResult = null) }

    /** The project's attached files for one request; those the model cannot take are named to the user. */
    private suspend fun files(id: String, platform: AiPlatform): List<Attachment> {
        val read = attachments(id, platform)
        if (read.unreadable.isNotEmpty()) _notices.emit(AiNotice(current(id), skipped = read.unreadable))
        return read.files
    }

    private companion object {
        const val TAG = "AiTasks"
    }
}
