package app.dibe.android.ai

import app.dibe.android.data.ReadAttachments
import app.dibe.android.data.Segment
import app.dibe.android.data.TranscriptRecord
import app.dibe.android.data.TranscriptStore
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class AiTasksTest {
    @get:Rule
    val temp = TemporaryFolder()

    /** The model: answers only once [release] opens, so a task is mid-request until then. */
    private val release = CountDownLatch(1)
    private val asked = CountDownLatch(1)
    @Volatile private var answer = "<!-- visuals: table 1, bar 1, pie 1, flow 1, timeline 1, tree 1 -->\n## Done"
    /** What the first requests get, in order; the rest get [answer]. */
    @Volatile private var answers = emptyList<String>()
    private val requests = AtomicInteger()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        // A request that waits does not keep the next one from arriving.
        executor = Executors.newCachedThreadPool { Thread(it).apply { isDaemon = true } }
        createContext("/") { exchange ->
            exchange.requestBody.readBytes()
            val answer = answers.getOrNull(requests.getAndIncrement()) ?: answer
            asked.countDown()
            release.await(10, TimeUnit.SECONDS)
            val bytes = """{"choices":[{"message":{"content":${JsonPrimitive(answer)}}}]}""".toByteArray()
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        start()
    }

    @After
    fun stop() = server.stop(0)

    private fun tasks(store: TranscriptStore) = AiTasks(
        store,
        AiClient(),
        { AiSettings(platform = AiPlatform.OPENAI, openaiBaseUrl = "http://127.0.0.1:${server.address.port}/v1", openaiApiKey = "k") },
        { _, _ -> ReadAttachments(emptyList(), emptyList()) },
        language = { "English" },
    )

    private val record = TranscriptRecord(name = "Weekly", sourcePath = "", createdAt = "2026-12-09T08:00:00Z", segments = listOf(Segment(0, 1, "hi")))

    @Test
    fun closingTheScreenDoesNotCancelTheSummary() = runBlocking {
        val store = TranscriptStore(temp.root)
        val id = store.save(record, null).id
        val tasks = tasks(store)
        // The screen's scope, as viewModelScope is: cancelled when the screen closes (onCleared).
        val screen = CoroutineScope(Job())
        screen.launch { tasks.summarize(id, "summary") }.join()
        withTimeout(5_000) { tasks.state.first { it[id]?.summarizing == true } }
        screen.cancel()
        release.countDown()
        withTimeout(10_000) { tasks.state.first { it[id]?.summarizing == false } }
        assertEquals("## Done", store.read(id)!!.summary)
    }

    @Test
    fun aRenameMidwayMovesTheStateAndTheSummaryFollows() = runBlocking {
        val store = TranscriptStore(temp.root)
        val id = store.save(record, null).id
        val tasks = tasks(store)
        tasks.summarize(id, "summary")
        withTimeout(5_000) { tasks.state.first { it[id]?.summarizing == true } }
        val renamed = store.rename(id, "Renamed")
        withTimeout(5_000) { tasks.state.first { it[renamed]?.summarizing == true } }
        release.countDown()
        withTimeout(10_000) { tasks.state.first { it[renamed]?.summarizing == false } }
        assertEquals("## Done", store.read(renamed)!!.summary)
        assertEquals(false, tasks.stateOf(id).summarizing)
    }

    private val plan = "<!-- visuals: table 1, bar 1, pie 1, flow 1, timeline 1, tree 1 -->"

    @Test
    fun aRequestedSummaryReplacesTheAutomaticOneEvenAfterARename() = runBlocking {
        answers = listOf("$plan\n## Automatic", "$plan\n## Requested")
        val store = TranscriptStore(temp.root)
        val id = store.save(record, null).id
        val tasks = tasks(store)
        val automatic = launch { tasks.autoSummarize(id) }
        withTimeout(5_000) { while (requests.get() < 1) delay(5) }
        // The automatic title lands while the automatic summary is still being written.
        val renamed = store.rename(id, "Renamed")
        tasks.summarize(renamed, "summary")
        withTimeout(5_000) { while (requests.get() < 2) delay(5) }
        release.countDown()
        withTimeout(10_000) { tasks.state.first { it[renamed]?.summarizing == false && store.read(renamed)!!.summary != null } }
        automatic.join()
        assertEquals("## Requested", store.read(renamed)!!.summary)
    }

    @Test
    fun anAutomaticSummaryLeavesTheRequestedOneToFinish() = runBlocking {
        answers = listOf("$plan\n## Requested", "$plan\n## Automatic")
        val store = TranscriptStore(temp.root)
        val id = store.save(record, null).id
        val tasks = tasks(store)
        tasks.summarize(id, "summary")
        withTimeout(5_000) { while (requests.get() < 1) delay(5) }
        withTimeout(5_000) { tasks.autoSummarize(id) }
        release.countDown()
        withTimeout(10_000) { tasks.state.first { it[id]?.summarizing == false } }
        assertEquals("## Requested", store.read(id)!!.summary)
        assertEquals(1, requests.get())
    }

    @Test
    fun anAutomaticSummaryIsSavedWhenItReturnsAndItsFailureShowsNoError() = runBlocking {
        release.countDown()
        val store = TranscriptStore(temp.root)
        val id = store.save(record, null).id
        val tasks = tasks(store)
        tasks.autoSummarize(id)
        assertEquals("## Done", store.read(id)!!.summary)
        server.stop(0)
        tasks.autoSummarize(id)
        assertEquals("## Done", store.read(id)!!.summary)
        assertEquals(null, tasks.stateOf(id).summaryError)
    }

    @Test
    fun anAddedChartGoesIntoTheSummaryAsItIsWhenTheModelAnswers() = runBlocking {
        val chart = "```dibe:chart\ntype: pie\nA | 60\nB | 40\n```"
        answer = "after: Budget\n$chart"
        val store = TranscriptStore(temp.root)
        val id = store.save(record.copy(summary = "## Budget\n\nOld."), null).id
        val tasks = tasks(store)
        tasks.addVisual(id, VisualKind.PIE, "the split")
        assertTrue(asked.await(5, TimeUnit.SECONDS))
        // Written again, by the reader or a new run, while the model was still drawing.
        store.update(id) { it.copy(summary = "## Budget\n\nNew.\n\n## Next\n\n- Ship") }
        release.countDown()
        withTimeout(10_000) { tasks.state.first { it[id]?.addingVisual == false } }
        assertEquals("## Budget\n\nNew.\n\n$chart\n\n## Next\n\n- Ship", store.read(id)!!.summary)
        assertEquals(AddVisualResult.ADDED, tasks.stateOf(id).visualResult)
    }

    @Test
    fun anAnswerWithNothingToDrawLeavesTheRecordAlone() = runBlocking {
        answer = ""
        val store = TranscriptStore(temp.root)
        val id = store.save(record.copy(summary = "Old."), null).id
        val tasks = tasks(store)
        release.countDown()
        tasks.addVisual(id, VisualKind.PIE, "the split")
        withTimeout(10_000) { tasks.state.first { it[id]?.addingVisual == false } }
        assertEquals("Old.", store.read(id)!!.summary)
        assertEquals(AddVisualResult.NO_DATA, tasks.stateOf(id).visualResult)
    }
}
