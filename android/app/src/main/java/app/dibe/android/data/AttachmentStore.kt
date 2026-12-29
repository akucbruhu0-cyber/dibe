package app.dibe.android.data

import android.util.Log
import app.dibe.android.ai.AiPlatform
import app.dibe.android.ai.Attachment
import app.dibe.android.ai.AttachmentKind
import app.dibe.android.ai.MAX_REQUEST_MEDIA_BYTES
import app.dibe.android.ai.MAX_ATTACHMENT_BYTES
import app.dibe.android.ai.attachmentKind
import app.dibe.android.ai.canRead
import app.dibe.android.ai.mimeType
import app.dibe.android.ai.readAttachment
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.util.UUID

private const val TAG = "AttachmentStore"
private const val MAX_NAME_CHARS = 120
/** Android's file system takes 255 bytes in a name; this leaves room for the ` (2)` of a second copy. */
private const val MAX_NAME_BYTES = 240

private val CONTROL = Regex("\\p{Cc}")
private val FORBIDDEN = Regex("[<>:\"|?*]")

/** A name that stays inside the folder it is written to, whatever the source called the file (desktop `safeFileName`). */
fun safeFileName(name: String): String {
    val clean = name.substringAfterLast('/').substringAfterLast('\\')
        .replace(CONTROL, "")
        .replace(FORBIDDEN, "_")
        .trim { it == '.' || it in JS_SPACES }
    if (clean.isEmpty()) return "file"
    fun fits(value: String) = value.length <= MAX_NAME_CHARS && value.toByteArray().size <= MAX_NAME_BYTES
    if (fits(clean)) return clean
    val dot = clean.lastIndexOf('.')
    val extension = if (dot > 0 && clean.length - dot <= 11) clean.substring(dot) else ""
    var stem = clean.dropLast(extension.length).take(MAX_NAME_CHARS - extension.length)
    while (!fits(stem + extension) || stem.lastOrNull()?.isHighSurrogate() == true) stem = stem.dropLast(1)
    return stem + extension
}

class AttachmentRejected(val reason: Reason, val fileName: String) : Exception("$reason") {
    enum class Reason { UNSUPPORTED, PDF_UNSUPPORTED, TOO_LARGE, UNREADABLE }
}

/** The attached files read for one request, and the names of those that cannot go with it. */
data class ReadAttachments(val files: List<Attachment>, val unreadable: List<String>)

/**
 * Files attached to a recording (desktop attachment-store.ts). Each is copied into the project folder
 * (`attachments/`), so every later summary and question can use it, wherever the original came from or
 * went. Files added while recording wait in [pendingDir] and move into the project when it is saved.
 * A null project id means those waiting files.
 */
class AttachmentStore(private val store: TranscriptStore, private val pendingDir: File, private val tempDir: File) {
    /** For copies started by a screen: leaving it must not lose the file. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** Guards the waiting files and the two fields that say whose they are. */
    private val pendingLock = Mutex()

    @Volatile
    private var recording = 0
    private val savedAs = HashMap<Int, String>()

    private val _revision = MutableStateFlow(0)
    /** Bumped after any list changes, so every row of chips showing one reloads. */
    val revision: StateFlow<Int> = _revision.asStateFlow()

    private val _skipped = MutableStateFlow<Map<String, List<String>>>(emptyMap())
    /** Per project, the files the last request could not take; see [skippedFor]. */
    val skipped: StateFlow<Map<String, List<String>>> = _skipped.asStateFlow()

    /** Which recording a file picked now belongs to; take it when the picker opens and hand it to [add]. */
    val recordingTicket: Int get() = recording

    /** [projectId]'s entry in [skipped], found through any rename since. */
    suspend fun skippedFor(projectId: String, notices: Map<String, List<String>>): List<String> = withContext(Dispatchers.IO) {
        val now = store.currentId(projectId)
        notices.entries.firstOrNull { store.currentId(it.key) == now }?.value.orEmpty()
    }

    suspend fun list(projectId: String?): List<StoredAttachment> =
        if (projectId != null) store.read(projectId)?.attachments.orEmpty()
        else pendingFiles().map { StoredAttachment(it.name, it.name, it.name, mimeType(it.name)) }

    suspend fun pendingFiles(): List<File> = withContext(Dispatchers.IO) { waiting() }

    private fun waiting(): List<File> =
        pendingDir.listFiles { file -> file.isFile && attachmentKind(file.name) != null }?.sortedBy { it.name }.orEmpty()

    /**
     * Copies what [open] reads into the project, or beside the waiting files. [displayName] comes from
     * another app and is not trusted. Throws [AttachmentRejected] or [IOException].
     */
    suspend fun add(projectId: String?, displayName: String, platform: AiPlatform, ticket: Int, open: () -> InputStream?) =
        withContext(Dispatchers.IO) {
            val name = safeFileName(displayName)
            val kind = attachmentKind(name) ?: throw AttachmentRejected(AttachmentRejected.Reason.UNSUPPORTED, name)
            if (!canRead(platform, kind)) throw AttachmentRejected(AttachmentRejected.Reason.PDF_UNSUPPORTED, name)
            tempDir.mkdirs()
            val temp = File.createTempFile("incoming", null, tempDir)
            try {
                copyLimited(name, temp, open)
                if (projectId != null) {
                    attach(projectId, temp, name)
                } else {
                    pendingLock.withLock {
                        // A slow copy can end after its recording was saved, or after the next one started.
                        val saved = savedAs[ticket]
                        when {
                            saved != null -> attach(saved, temp, name)
                            ticket == recording -> Files.move(temp.toPath(), freeFile(pendingDir, name).toPath())
                            else -> throw AttachmentRejected(AttachmentRejected.Reason.UNREADABLE, name)
                        }
                    }
                }
            } finally {
                temp.delete()
                changed()
            }
        }

    /** The limit counts the bytes that arrive; the size a provider reports is not trusted. */
    private suspend fun copyLimited(name: String, target: File, open: () -> InputStream?) = withContext(Dispatchers.IO) {
        try {
            val input = open() ?: throw AttachmentRejected(AttachmentRejected.Reason.UNREADABLE, name)
            input.use { source ->
                target.outputStream().use { sink ->
                    val buffer = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        ensureActive()
                        val count = source.read(buffer)
                        if (count < 0) break
                        total += count
                        if (total > MAX_ATTACHMENT_BYTES) throw AttachmentRejected(AttachmentRejected.Reason.TOO_LARGE, name)
                        sink.write(buffer, 0, count)
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: AttachmentRejected) {
            throw e
        } catch (e: Exception) {
            // Another app's provider: IOException, SecurityException and others all mean the same here.
            Log.w(TAG, "could not copy a picked file: ${e.javaClass.simpleName}")
            throw AttachmentRejected(AttachmentRejected.Reason.UNREADABLE, name)
        }
    }

    /** A file in [folder] that does not exist yet, named after [name]. */
    private fun freeFile(folder: File, name: String): File {
        if (!folder.isDirectory && !folder.mkdirs()) throw IOException("cannot create $folder")
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val extension = if (dot > 0) name.substring(dot) else ""
        return generateSequence(1) { it + 1 }
            .map { n -> File(folder, if (n == 1) name else "$stem ($n)$extension") }
            .first { !it.exists() }
    }

    /** Copies [source], leaving it where it is: it is the only copy until the record names the new one. */
    private suspend fun attach(projectId: String, source: File, name: String) {
        store.locked(projectId) { folder, record ->
            val target = freeFile(File(folder, ATTACHMENTS_FOLDER), name)
            try {
                Files.copy(source.toPath(), target.toPath())
                val entry = StoredAttachment(UUID.randomUUID().toString(), name, "$ATTACHMENTS_FOLDER/${target.name}", mimeType(name))
                store.write(folder, record.copy(attachments = record.attachments.orEmpty() + entry))
            } catch (e: IOException) {
                target.delete()
                throw e
            }
        }
    }

    suspend fun remove(projectId: String?, id: String) {
        try {
            if (projectId == null) {
                // Matched against the listing, so an id never becomes a path.
                pendingLock.withLock { withContext(Dispatchers.IO) { waiting().firstOrNull { it.name == id }?.delete() } }
            } else {
                store.locked(projectId) { folder, record ->
                    val gone = record.attachments?.firstOrNull { it.id == id } ?: return@locked
                    store.write(folder, record.copy(attachments = record.attachments - gone))
                    fileOf(folder, gone).delete()
                }
                _skipped.update { notices -> notices.filterKeys { store.currentId(it) != store.currentId(projectId) } }
            }
        } finally {
            changed()
        }
    }

    /** [StoredAttachment.file] is `attachments/<leaf>`; reading a record rejects anything else. */
    private fun fileOf(folder: File, item: StoredAttachment) =
        File(File(folder, ATTACHMENTS_FOLDER), item.file.substringAfterLast('/').substringAfterLast('\\'))

    /** A new recording starts with no files of its own: what an unsaved one left is not sent with the next. */
    suspend fun beginRecording() {
        pendingLock.withLock {
            recording++
            withContext(Dispatchers.IO) { waiting().forEach { it.delete() } }
        }
        changed()
    }

    /** The running recording is now [projectId]: its waiting files move there, as will any still being copied. */
    suspend fun recordingSaved(projectId: String) {
        pendingLock.withLock {
            savedAs[recording] = projectId
            move(projectId, pendingFiles())
        }
        changed()
    }

    /** Moves [files], waiting ones a dead process left, into its recovered recording. */
    suspend fun adopt(projectId: String, files: List<File>) {
        pendingLock.withLock { move(projectId, files) }
        changed()
    }

    /** One that cannot move stays waiting. */
    private suspend fun move(projectId: String, files: List<File>) {
        for (file in files.filter { it.isFile }) {
            try {
                attach(projectId, file, file.name)
                file.delete()
            } catch (e: IOException) {
                Log.w(TAG, "could not move an attachment into its project", e)
            }
        }
    }

    /** The project's attached files, read for one request. Throws [IOException] when the project cannot be read. */
    suspend fun read(projectId: String, platform: AiPlatform): ReadAttachments {
        // Under the store's lock: the AI title can rename the folder while a summary starts.
        val (key, result) = store.locked(projectId) { folder, record ->
            val files = mutableListOf<Attachment>()
            val unreadable = mutableListOf<String>()
            var mediaBytes = 0L
            for (item in record.attachments.orEmpty()) {
                val file = fileOf(folder, item)
                val kind = attachmentKind(file.name)
                val size = if (kind == null || kind == AttachmentKind.TEXT) 0L else file.length()
                val fits = mediaBytes + size <= MAX_REQUEST_MEDIA_BYTES
                val read = if (kind == null || !fits || !canRead(platform, kind)) null else try {
                    readAttachment(file, kind).copy(name = item.name)
                } catch (e: Exception) {
                    // The class only: a parser's message can quote the file.
                    Log.w(TAG, "could not read an attachment: ${e.javaClass.simpleName}")
                    null
                } catch (e: OutOfMemoryError) {
                    Log.w(TAG, "not enough memory to read an attachment")
                    null
                }
                if (read == null) {
                    unreadable += item.name
                } else {
                    files += read
                    mediaBytes += size
                }
            }
            folder.name to ReadAttachments(files, unreadable)
        }
        _skipped.update { if (result.unreadable.isEmpty()) it - key else it + (key to result.unreadable) }
        return result
    }

    private fun changed() = _revision.update { it + 1 }
}
