package app.dibe.android.data

import app.dibe.android.ai.AiPlatform
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.InputStream

class AttachmentStoreTest {
    @get:Rule
    val temp = TemporaryFolder()

    private lateinit var root: File
    private lateinit var pending: File
    private lateinit var incoming: File
    private lateinit var store: TranscriptStore
    private lateinit var attachments: AttachmentStore
    private val record = TranscriptRecord(name = "lesson", sourcePath = "", createdAt = "2026-11-09T08:15:30.123Z", segments = emptyList())

    @Before
    fun setUp() {
        root = temp.newFolder("transcripts")
        pending = File(temp.root, "pending")
        incoming = File(temp.root, "incoming")
        store = TranscriptStore(root)
        attachments = AttachmentStore(store, pending, incoming)
    }

    private suspend fun add(
        projectId: String?,
        name: String,
        text: String = "body",
        platform: AiPlatform = AiPlatform.CLAUDE,
        ticket: Int = attachments.recordingTicket,
    ) = attachments.add(projectId, name, platform, ticket) { text.byteInputStream() }

    private suspend fun rejection(block: suspend () -> Unit): AttachmentRejected.Reason? = try {
        block()
        null
    } catch (e: AttachmentRejected) {
        e.reason
    }

    private fun copyOf(id: String, leaf: String) = File(root, "$id/attachments/$leaf")

    @Test
    fun aNameStaysInsideItsFolder() {
        assertEquals("passwd", safeFileName("../../etc/passwd"))
        assertEquals("boot.ini", safeFileName("..\\..\\boot.ini"))
        assertEquals("hidden", safeFileName(".hidden"))
        assertEquals("שיעור 4_ מבוא.pdf", safeFileName("שיעור 4: מבוא.pdf"))
        assertEquals("ab.txt", safeFileName("a\u0000b\n\u0085.txt"))
        assertEquals("a_b_c_d_e_f_.txt", safeFileName("a<b>c\"d|e?f*.txt"))
        assertEquals("file", safeFileName(".."))
        assertEquals("file", safeFileName("dir/"))
        assertEquals("a.txt", safeFileName("  .a.txt. 　"))
        // A hostile provider's endless name must not blow the stack or take forever.
        assertEquals(120, safeFileName("a" + ". ".repeat(200_000) + "b").length)
        val long = safeFileName("${"x".repeat(300)}.pdf")
        assertEquals(120, long.length)
        assertTrue(long.endsWith(".pdf"))
        // Android's file system counts bytes (255), so a long name in a 3-byte script is cut further.
        val wide = safeFileName("${"中".repeat(200)}.pdf")
        assertTrue(wide.toByteArray().size <= 240 && wide.endsWith(".pdf"))
    }

    @Test
    fun copiesIntoTheProjectAndRecordsIt() = runTest {
        val id = store.save(record, null).id
        add(id, "slides.txt", "slide one")
        add(id, "slides.txt", "another deck")

        val list = store.read(id)!!.attachments!!
        assertEquals(listOf("attachments/slides.txt", "attachments/slides (2).txt"), list.map { it.file })
        assertEquals(StoredAttachment(list[0].id, "slides.txt", "attachments/slides.txt", "text/plain", "device"), list[0])
        assertEquals("another deck", copyOf(id, "slides (2).txt").readText())
        assertEquals(list, attachments.list(id))
        assertTrue(incoming.list().orEmpty().isEmpty())
    }

    @Test
    fun aHostileDisplayNameNeverLeavesTheAttachmentsFolder() = runTest {
        val id = store.save(record, null).id
        add(id, "../../../escape.txt")
        assertEquals("attachments/escape.txt", store.read(id)!!.attachments!!.single().file)
        assertEquals("escape.txt", store.read(id)!!.attachments!!.single().name)
        assertFalse(File(temp.root, "escape.txt").exists())
    }

    @Test
    fun theLimitIsEnforcedWhileCopying() = runTest {
        val id = store.save(record, null).id
        var served = 0L
        // Never ends: only counting while copying can stop it.
        val endless = object : InputStream() {
            override fun read(): Int = 0
            override fun read(b: ByteArray, off: Int, len: Int): Int = len.also { served += it }
        }
        assertEquals(AttachmentRejected.Reason.TOO_LARGE, rejection { attachments.add(id, "big.txt", AiPlatform.CLAUDE, 0) { endless } })
        assertTrue(served < 21L * 1024 * 1024)
        assertNull(store.read(id)!!.attachments)
        assertTrue(incoming.list().orEmpty().isEmpty())
        assertFalse(copyOf(id, "big.txt").exists())

        attachments.add(id, "edge.txt", AiPlatform.CLAUDE, 0) { ByteArray(20 * 1024 * 1024).inputStream() }
        assertEquals(1, store.read(id)!!.attachments!!.size)
    }

    @Test
    fun refusesWhatItCannotSend() = runTest {
        val id = store.save(record, null).id
        assertEquals(AttachmentRejected.Reason.UNSUPPORTED, rejection { add(id, "app.exe") })
        assertEquals(AttachmentRejected.Reason.PDF_UNSUPPORTED, rejection { add(id, "page.pdf", platform = AiPlatform.OLLAMA) })
        assertEquals(AttachmentRejected.Reason.UNREADABLE, rejection { attachments.add(id, "a.txt", AiPlatform.CLAUDE, 0) { null } })
        assertEquals(
            AttachmentRejected.Reason.UNREADABLE,
            rejection { attachments.add(id, "a.txt", AiPlatform.CLAUDE, 0) { throw SecurityException("grant gone") } },
        )
        assertNull(store.read(id)!!.attachments)
    }

    @Test
    fun removingDeletesOnlyThatCopy() = runTest {
        val id = store.save(record, null).id
        add(id, "a.txt")
        add(id, "b.txt")
        val (a, b) = store.read(id)!!.attachments!!
        attachments.remove(id, a.id)
        assertEquals(listOf(b), store.read(id)!!.attachments)
        assertFalse(copyOf(id, "a.txt").exists())
        attachments.remove(id, b.id)
        assertNull(store.read(id)!!.attachments)
        assertFalse("attachments" in File(root, "$id/transcript.vibe.json").readText().substringAfter("\"segments\""))
    }

    @Test
    fun filesAddedWhileRecordingWaitAndThenMoveIntoItsProject() = runTest {
        attachments.beginRecording()
        add(null, "slides.txt", "slide one")
        assertEquals(listOf("slides.txt"), attachments.list(null).map { it.name })

        val id = store.save(record, null).id
        attachments.recordingSaved(id)

        assertEquals(listOf("attachments/slides.txt"), store.read(id)!!.attachments!!.map { it.file })
        assertEquals("slide one", copyOf(id, "slides.txt").readText())
        assertTrue(attachments.list(null).isEmpty())
    }

    @Test
    fun aWaitingFileCanBeTakenBack_evenWithANumberedLongName() = runTest {
        val long = "${"x".repeat(200)}.txt"
        add(null, long)
        add(null, long)
        val waiting = attachments.list(null)
        assertEquals(2, waiting.size)
        waiting.forEach { attachments.remove(null, it.id) }
        assertTrue(attachments.list(null).isEmpty())
        attachments.remove(null, "../transcripts")
        assertTrue(root.exists())
    }

    @Test
    fun aCopyThatEndsAfterTheSaveStillJoinsItsOwnRecording() = runTest {
        attachments.beginRecording()
        val picked = attachments.recordingTicket
        val id = store.save(record, null).id
        attachments.recordingSaved(id)
        attachments.beginRecording()

        add(null, "late.txt", ticket = picked)

        assertEquals(listOf("late.txt"), store.read(id)!!.attachments!!.map { it.name })
        assertTrue(attachments.list(null).isEmpty())
    }

    @Test
    fun aNewRecordingStartsWithNoFilesOfItsOwn() = runTest {
        attachments.beginRecording()
        val never = attachments.recordingTicket
        add(null, "from-a-lost-lesson.txt")

        attachments.beginRecording()

        assertTrue(attachments.list(null).isEmpty())
        // Nor does a slow copy picked for the recording that was never saved.
        assertEquals(AttachmentRejected.Reason.UNREADABLE, rejection { add(null, "slow.txt", ticket = never) })
        assertTrue(attachments.list(null).isEmpty())
    }

    @Test
    fun recoveryAdoptsTheFilesTheDeadRecordingLeft() = runTest {
        add(null, "a.txt")
        // A new process: nothing in memory, the files still on disk.
        val restarted = AttachmentStore(store, pending, incoming)
        val left = restarted.pendingFiles()
        val id = store.save(record, null).id
        restarted.adopt(id, left)
        assertEquals(listOf("a.txt"), store.read(id)!!.attachments!!.map { it.name })
        assertTrue(restarted.pendingFiles().isEmpty())
    }

    @Test
    fun aFileThatCannotMoveStaysWaiting() = runTest {
        add(null, "a.txt")
        attachments.recordingSaved("no-such-project")
        assertEquals(listOf("a.txt"), attachments.list(null).map { it.name })
    }

    @Test
    fun readsForARequestAndNamesWhatCannotGo() = runTest {
        val id = store.save(record, null).id
        add(id, "slides.txt", "slide one")
        add(id, "page.pdf", "%PDF")
        add(id, "broken.docx", "not a zip")
        assertTrue(copyOf(id, "slides.txt").delete())

        val ollama = attachments.read(id, AiPlatform.OLLAMA)
        assertTrue(ollama.files.isEmpty())
        assertEquals(listOf("slides.txt", "page.pdf", "broken.docx"), ollama.unreadable)
        assertEquals(ollama.unreadable, attachments.skippedFor(id, attachments.skipped.value))

        val claude = attachments.read(id, AiPlatform.CLAUDE)
        assertEquals(listOf("page.pdf"), claude.files.map { it.name })
        // The notice follows the project through a rename.
        val renamed = store.rename(id, "renamed")
        assertEquals(listOf("slides.txt", "broken.docx"), attachments.skippedFor(renamed, attachments.skipped.value))
    }

    @Test
    fun recordsParseOnlyFilesDirectlyInsideTheAttachmentsFolder() {
        fun entry(file: String) = """{"id":"1","name":"x","file":${JsonPrimitive(file)},"mime":"text/plain","source":"drive"}"""
        fun decode(list: String) = TranscriptStore.decodeRecord("""{"name":"n","segments":[],"attachments":$list}""")!!.attachments
        val bad = listOf("../../secret.txt", "attachments/../secret.txt", "/etc/passwd", "attachments/..", "attachments/.", "attachments/", "attachments/a/b", "attachments", "other/a")
        assertNull(decode(bad.joinToString(",", "[", "]", transform = ::entry)))
        assertEquals(
            listOf(StoredAttachment("1", "x", "attachments/ok.txt", "text/plain", "drive")),
            decode("[" + entry("attachments/ok.txt") + """,{"id":2,"name":"x","file":"attachments/a","mime":"m"},"junk"]"""),
        )
        assertNull(decode("{}"))
    }

    @Test
    fun theRecordKeepsAttachmentsAndFieldsThisVersionDoesNotKnow() = runTest {
        val id = store.save(record, null).id
        val file = File(root, "$id/transcript.vibe.json")
        file.writeText("""{"name":"n","segments":[],"addedByANewerDibe":{"keep":[1,2.5,null]},"later":true}""")
        add(id, "a.txt")
        store.update(id) { it.copy(summary = "סיכום") }
        store.rename(id, "new name").let { renamed ->
            val written = Json.parseToJsonElement(File(root, "$renamed/transcript.vibe.json").readText()).jsonObject
            assertEquals(Json.parseToJsonElement("""{"keep":[1,2.5,null]}"""), written["addedByANewerDibe"])
            assertEquals("true", written["later"]!!.jsonPrimitive.content)
            val entry = written["attachments"]!!.jsonArray.single().jsonObject
            assertEquals(listOf("id", "name", "file", "mime", "source"), entry.keys.toList())
        }
    }

    @Test
    fun imagesAndPdfsPastOneRequestsLimitAreNamedNotLoaded() = runTest {
        val id = store.save(record, null).id
        // Each is within the per-file limit; together they would be built into one request in memory.
        val half = "x".repeat(16 * 1024 * 1024)
        add(id, "first.pdf", half)
        add(id, "second.pdf", half)
        add(id, "notes.txt", "text still goes")

        val read = attachments.read(id, AiPlatform.CLAUDE)

        assertEquals(listOf("first.pdf", "notes.txt"), read.files.map { it.name }.sorted())
        assertEquals(listOf("second.pdf"), read.unreadable)
    }
}
