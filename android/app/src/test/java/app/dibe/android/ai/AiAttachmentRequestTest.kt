package app.dibe.android.ai

import app.dibe.android.ai.AiClient.Companion.inputBudgetBytes
import app.dibe.android.data.Segment
import app.dibe.android.data.TranscriptRecord
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetSocketAddress

/** Request shapes with attached files, as desktop/src/lib/ai/client.ts and use-summaries.ts send them. */
class AiAttachmentRequestTest {
    private val requests = mutableListOf<JsonObject>()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/") { exchange ->
            requests += Json.parseToJsonElement(exchange.requestBody.readBytes().decodeToString()).jsonObject
            // One body that every provider's reader finds its answer in.
            val bytes = """{"response":"ok","content":[{"text":"ok"}],"choices":[{"message":{"content":"ok"}}]}""".toByteArray()
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        start()
    }
    private val base = "http://127.0.0.1:${server.address.port}"
    private val client = AiClient(claudeUrl = "$base/messages", geminiBaseUrl = "$base/gemini")

    @After
    fun stop() = server.stop(0)

    private val image = Attachment("a.png", AttachmentKind.IMAGE, "image/png", "IMG")
    private val pdf = Attachment("b.pdf", AttachmentKind.PDF, "application/pdf", "PDF")
    private val text = Attachment("c.txt", AttachmentKind.TEXT, "text/plain", "glossary")
    private val record = TranscriptRecord(name = "n", sourcePath = "", createdAt = "", segments = listOf(Segment(0, 1, "שלום")))

    private fun settings(platform: AiPlatform, context: Int = 65_536) = AiSettings(
        platform = platform, claudeApiKey = "k", openaiApiKey = "k", geminiApiKey = "k",
        openaiBaseUrl = base, ollamaBaseUrl = base, contextTokens = context,
    )

    private suspend fun contentOf(platform: AiPlatform, files: List<Attachment>): JsonElement {
        client.ask(record, "q", settings(platform), "English", files = files)
        return requests.last()["messages"]!!.jsonArray.last().jsonObject["content"]!!
    }

    private fun json(value: String) = Json.parseToJsonElement(value)
    private val JsonElement.text get() = jsonObject["text"]!!.jsonPrimitive.content

    @Test
    fun claudePutsImageAndDocumentBlocksBeforeTheText() = runTest {
        val content = contentOf(AiPlatform.CLAUDE, listOf(image, pdf, text)).jsonArray
        assertEquals(json("""{"type":"image","source":{"type":"base64","media_type":"image/png","data":"IMG"}}"""), content[0])
        assertEquals(json("""{"type":"document","source":{"type":"base64","media_type":"application/pdf","data":"PDF"}}"""), content[1])
        assertEquals(3, content.size)
        assertEquals("text", content[2].jsonObject["type"]!!.jsonPrimitive.content)
        assertTrue(content[2].text.contains("Attached files: a.png, b.pdf, c.txt."))
        assertTrue(content[2].text.endsWith("--- Attached file: c.txt ---\nglossary"))
    }

    @Test
    fun openAiSendsAPdfAsAFilePart() = runTest {
        val content = contentOf(AiPlatform.OPENAI, listOf(image, pdf)).jsonArray
        assertTrue(content[0].text.startsWith("Transcript:"))
        assertEquals(json("""{"type":"image_url","image_url":{"url":"data:image/png;base64,IMG"}}"""), content[1])
        assertEquals(json("""{"type":"file","file":{"filename":"b.pdf","file_data":"data:application/pdf;base64,PDF"}}"""), content[2])
    }

    @Test
    fun geminiSendsBothAsImageUrl() = runTest {
        val content = contentOf(AiPlatform.GEMINI, listOf(image, pdf)).jsonArray
        assertEquals(json("""{"type":"image_url","image_url":{"url":"data:image/png;base64,IMG"}}"""), content[1])
        assertEquals(json("""{"type":"image_url","image_url":{"url":"data:application/pdf;base64,PDF"}}"""), content[2])
    }

    @Test
    fun ollamaSendsImagesBesideThePrompt() = runTest {
        client.ask(record, "q", settings(AiPlatform.OLLAMA), "English", files = listOf(image, text))
        assertEquals(json("""["IMG"]"""), requests.last()["images"])
        assertTrue(requests.last()["prompt"]!!.jsonPrimitive.content.endsWith("glossary"))
    }

    @Test
    fun textFilesAloneKeepThePlainStringContent() = runTest {
        for (platform in listOf(AiPlatform.CLAUDE, AiPlatform.OPENAI, AiPlatform.GEMINI)) {
            assertTrue(contentOf(platform, listOf(text)).jsonPrimitive.content.endsWith("glossary"))
        }
        client.ask(record, "q", settings(AiPlatform.OLLAMA), "English", files = listOf(text))
        assertTrue("images" !in requests.last())
    }

    private fun prompts() = requests.map { it["messages"]!!.jsonArray.last().jsonObject["content"]!! }

    @Test
    fun filesGoWithTheFinalSummaryRequestOnly_neverWithPartsTitlesOrVisuals() = runTest {
        val long = record.copy(segments = List(300) { Segment(0, 1, "x".repeat(40)) })
        val settings = settings(AiPlatform.OPENAI, context = 4096)
        client.summarize(long, settings, "English", files = listOf(image, text))
        val sent = prompts()
        assertTrue(sent.size > 2)
        assertTrue(sent.dropLast(1).none { it is JsonArray || it.jsonPrimitive.content.contains("Attached file") })
        assertTrue(sent.last().jsonArray[0].text.contains("--- Attached file: c.txt ---\nglossary"))

        requests.clear()
        client.title(long, settings)
        client.addVisual(long, "summary", VisualKind.PIE, "the split", settings, "English")
        assertTrue(prompts().none { it is JsonArray || it.jsonPrimitive.content.contains("Attached file") })
    }

    @Test
    fun attachedTextLeavesLessRoomForEachPart() = runTest {
        val long = record.copy(segments = List(400) { Segment(0, 1, "x".repeat(40)) })
        val settings = settings(AiPlatform.OPENAI, context = 8192)
        client.summarize(long, settings, "English")
        val without = requests.size
        requests.clear()
        client.summarize(long, settings, "English", files = listOf(text.copy(data = "g".repeat(inputBudgetBytes(8192) / 3))))
        assertTrue("${requests.size} > $without", requests.size > without)
    }

    private suspend fun refusal(block: suspend () -> Unit): AiException.Kind? = try {
        block()
        null
    } catch (e: AiException) {
        e.kind
    }

    @Test
    fun attachedTextOverHalfTheBudgetIsRefusedBeforeAnythingIsSent() = runTest {
        val settings = settings(AiPlatform.OPENAI, context = 4096)
        val huge = listOf(text.copy(data = "g".repeat(inputBudgetBytes(4096) / 2)))
        assertEquals(AiException.Kind.ATTACHMENTS_TOO_LONG, refusal { client.summarize(record, settings, "English", files = huge) })
        assertEquals(AiException.Kind.ATTACHMENTS_TOO_LONG, refusal { client.ask(record, "q", settings, "English", files = huge) })
        assertTrue(requests.isEmpty())
    }

    @Test
    fun aLongPromptWithNoAttachedTextIsNotRefused() = runTest {
        val custom = settings(AiPlatform.OPENAI, context = 4096)
            .copy(preset = "custom", prompt = "p".repeat(inputBudgetBytes(4096) * 3 / 4) + " {transcript}")
        assertEquals(null, refusal { client.summarize(record, custom, "English") })
        assertEquals(null, refusal { client.summarize(record, custom, "English", files = listOf(image)) })
    }

    @Test
    fun attachedTextCountsAgainstTheQuestionsRoom() = runTest {
        // Fits whole beside nothing, but not beside the attached text: the summary stands in.
        val record = record.copy(segments = List(100) { Segment(0, 1, "x".repeat(40)) }, summary = "the summary")
        val settings = settings(AiPlatform.OPENAI, context = 4096)
        client.ask(record, "q", settings, "English")
        assertTrue(prompts().last().jsonPrimitive.content.startsWith("Transcript:\n"))
        client.ask(record, "q", settings, "English", files = listOf(text.copy(data = "g".repeat(3_000))))
        assertTrue(prompts().last().jsonPrimitive.content.contains("Transcript (summary):\n\"\"\"\nthe summary"))
    }
}
