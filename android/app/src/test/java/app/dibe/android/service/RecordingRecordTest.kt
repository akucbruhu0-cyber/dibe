package app.dibe.android.service

import app.dibe.android.R
import app.dibe.android.data.Segment
import app.dibe.android.data.TranscriptRecord
import app.dibe.android.data.TranscriptStore
import app.dibe.android.ui.transcript.missingText
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.time.LocalDateTime

/** What the transcript screen says of a recording without all its text, from the saved record alone. */
class RecordingRecordTest {
    @get:Rule
    val temp = TemporaryFolder()

    private val line = listOf(Segment(0, 100, "hi"))

    private fun finished(segments: List<Segment>, failed: Boolean) =
        recordingRecord(LocalDateTime.of(2026, 12, 28, 10, 0), File("a.wav"), File("/m/model.bin"), "auto", segments, null, failed)

    /** Read by a new store, as after a restart. */
    private suspend fun afterRestart(record: TranscriptRecord): TranscriptRecord {
        val id = TranscriptStore(temp.root).save(record, temp.newFile("staged-${System.nanoTime()}.wav")).id
        return TranscriptStore(temp.root).read(id)!!
    }

    @Test
    fun aFailedTranscriptionIsNotARecordingWithoutSpeech() = runTest {
        assertEquals(R.string.transcript_failed, missingText(afterRestart(finished(emptyList(), failed = true))))
        assertEquals(R.string.transcript_empty, missingText(afterRestart(finished(emptyList(), failed = false))))
        // The lines heard live are kept, but they are not the whole recording.
        assertEquals(R.string.transcript_failed, missingText(afterRestart(finished(line, failed = true))))
        assertNull(missingText(afterRestart(finished(line, failed = false))))
    }

    @Test
    fun onlyAFailedTranscriptionIsKeptFromTheAutomaticSummary() = runTest {
        assertTrue(afterRestart(finished(line, failed = true)).transcriptionFailed)
        assertFalse(afterRestart(finished(line, failed = false)).transcriptionFailed)
        // Made elsewhere, naming neither: its text is all there is.
        assertFalse(finished(line, failed = false).copy(modelPath = null, language = null).transcriptionFailed)
    }

    @Test
    fun transcribingItAgainClearsTheFailure() = runTest {
        val failed = afterRestart(finished(emptyList(), failed = true))
        // What FileJob writes into the transcript it fills.
        assertNull(missingText(failed.copy(segments = line, language = "he", modelPath = "/m/other.bin")))
        assertEquals(R.string.transcript_empty, missingText(failed.copy(segments = emptyList(), language = "he", modelPath = "/m/other.bin")))
    }

    @Test
    fun aRecordingRecoveredAfterTheAppDiedKeepsItsOwnWords() = runTest {
        val recovered = TranscriptRecord(name = "Record-x", sourcePath = "", createdAt = "2026-12-28T10:00:00Z", segments = emptyList())
        assertEquals(R.string.transcript_untranscribed, missingText(afterRestart(recovered)))
        // A record with text that names neither model nor language (made elsewhere) claims nothing.
        assertNull(missingText(recovered.copy(segments = line)))
    }
}
