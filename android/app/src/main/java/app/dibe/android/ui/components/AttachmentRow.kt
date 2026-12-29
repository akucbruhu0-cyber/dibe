@file:OptIn(ExperimentalLayoutApi::class)

package app.dibe.android.ui.components

import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.dibe.android.DibeApp
import app.dibe.android.R
import app.dibe.android.ai.MAX_ATTACHMENT_MB
import app.dibe.android.app
import app.dibe.android.data.AttachmentRejected
import app.dibe.android.data.StoredAttachment
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import java.io.IOException

/** A file name keeps its own direction inside a sentence in the other one. */
private fun isolated(name: String) = "⁨$name⁩"

internal fun isolatedNames(names: List<String>) = names.joinToString(", ", transform = ::isolated)

/**
 * The files the AI reads beside a recording, as chips with a button to add more. Quiet by the brand's
 * rules: nothing here is the AI working, so no glow and no spark; a failure is ink on a faint spark.
 * Without a [projectId] the files wait for the recording that is running.
 */
@Composable
internal fun AttachmentRow(projectId: String?, modifier: Modifier = Modifier) {
    val app = LocalContext.current.app
    val attachments = app.attachments
    val revision by attachments.revision.collectAsStateWithLifecycle()
    val notices by attachments.skipped.collectAsStateWithLifecycle()
    val items by produceState(emptyList<StoredAttachment>(), projectId, revision) { value = attachments.list(projectId) }
    val skipped by produceState(emptyList<String>(), projectId, notices) {
        value = projectId?.let { attachments.skippedFor(it, notices) }.orEmpty()
    }
    val scope = rememberCoroutineScope()
    var adding by remember { mutableIntStateOf(0) }
    var rejected by remember(projectId) { mutableStateOf<AttachmentRejected?>(null) }
    var removeFailed by remember(projectId) { mutableStateOf(false) }
    // Taken when the picker opens: its answer can arrive after that recording has ended.
    var ticket by rememberSaveable { mutableIntStateOf(0) }
    // The system picker offers Google Drive and other providers beside the phone's own files.
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        rejected = null
        removeFailed = false
        // In the store's scope, so leaving the screen does not cancel the copy.
        val work = attachments.scope.async { app.addPicked(projectId, uris, ticket) }
        scope.launch {
            adding++
            try {
                rejected = work.await()
            } finally {
                adding--
            }
        }
    }

    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            items.forEach { item ->
                Chip(item) {
                    removeFailed = false
                    val work = attachments.scope.async { attachments.remove(projectId, item.id) }
                    scope.launch {
                        try {
                            work.await()
                        } catch (e: IOException) {
                            removeFailed = true
                        }
                    }
                }
            }
            TextButton(
                onClick = {
                    ticket = attachments.recordingTicket
                    // Any type: providers label .md, .srt or .yaml in too many ways to filter on. The name decides.
                    picker.launch(arrayOf("*/*"))
                },
                enabled = adding == 0,
            ) {
                if (adding > 0) CircularProgressIndicator(Modifier.size(16.dp), color = LocalContentColor.current, strokeWidth = 2.dp)
                else Icon(Icons.Outlined.AttachFile, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text(stringResource(R.string.attachments_attach))
            }
        }
        rejected?.let { ErrorNote(message(it)) }
        if (removeFailed) ErrorNote(stringResource(R.string.transcript_save_failed))
        if (skipped.isNotEmpty()) ErrorNote(stringResource(R.string.attachments_skipped, isolatedNames(skipped)))
    }
}

@Composable
private fun Chip(item: StoredAttachment, onRemove: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier
            .clip(CircleShape)
            .background(colors.secondaryContainer)
            .border(1.dp, colors.outlineVariant, CircleShape)
            .padding(start = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val icon = if (item.mime.startsWith("image/")) Icons.Outlined.Image else Icons.Outlined.Description
        Icon(icon, contentDescription = null, modifier = Modifier.size(16.dp), tint = colors.onSurfaceVariant)
        Spacer(Modifier.width(6.dp))
        // Its own paragraph, directed by its own letters: a Latin name stays in order inside a Hebrew screen.
        Text(
            item.name,
            Modifier.widthIn(max = 200.dp),
            color = colors.onSecondaryContainer,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.labelMedium.copy(textDirection = TextDirection.Content),
        )
        IconButton(onClick = onRemove) {
            Icon(
                Icons.Outlined.Close,
                contentDescription = stringResource(R.string.attachments_remove, isolated(item.name)),
                modifier = Modifier.size(16.dp),
                tint = colors.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun message(rejected: AttachmentRejected): String {
    val name = isolated(rejected.fileName)
    return when (rejected.reason) {
        AttachmentRejected.Reason.UNSUPPORTED -> stringResource(R.string.attachments_unsupported, name)
        AttachmentRejected.Reason.PDF_UNSUPPORTED -> stringResource(R.string.attachments_pdf_unsupported)
        AttachmentRejected.Reason.TOO_LARGE -> stringResource(R.string.attachments_too_large, name, MAX_ATTACHMENT_MB)
        AttachmentRejected.Reason.UNREADABLE -> stringResource(R.string.attachments_read_failed, name)
    }
}

@Composable
private fun ErrorNote(text: String) {
    // An error is ink on a faint spark: red is recording.
    Text(
        text,
        Modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.small)
            .background(MaterialTheme.colorScheme.errorContainer)
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        color = MaterialTheme.colorScheme.onErrorContainer,
        style = MaterialTheme.typography.bodySmall,
    )
}

/** Copies the picked documents in. One that fails does not stop the rest; the last such is returned. */
private suspend fun DibeApp.addPicked(projectId: String?, uris: List<Uri>, ticket: Int): AttachmentRejected? {
    var rejected: AttachmentRejected? = null
    val platform = settings.settings.value.ai.platform
    for (uri in uris) {
        val name = displayName(uri) ?: uri.lastPathSegment ?: "file"
        try {
            attachments.add(projectId, name, platform, ticket) { contentResolver.openInputStream(uri) }
        } catch (e: AttachmentRejected) {
            rejected = e
        } catch (e: IOException) {
            rejected = AttachmentRejected(AttachmentRejected.Reason.UNREADABLE, name)
        }
    }
    return rejected
}

/** Another app's answer: untrusted (see `safeFileName`), and its query can fail in any way. */
private fun DibeApp.displayName(uri: Uri): String? = try {
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0) else null
    }
} catch (e: RuntimeException) {
    null
}
