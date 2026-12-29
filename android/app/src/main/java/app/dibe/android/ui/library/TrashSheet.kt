@file:OptIn(ExperimentalMaterial3Api::class)

package app.dibe.android.ui.library

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import app.dibe.android.R
import app.dibe.android.data.TranscriptStore
import app.dibe.android.data.TrashEntry

/** Deleted recordings with the hours they have left, each restorable or deletable at once (after a confirm). */
@Composable
internal fun TrashSheet(
    entries: List<TrashEntry>,
    snackbar: SnackbarHostState,
    onRestore: (TrashEntry) -> Unit,
    onDeleteForever: (TrashEntry) -> Unit,
    onDismiss: () -> Unit,
) {
    var deleting by rememberSaveable { mutableStateOf<String?>(null) }
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.padding(horizontal = 24.dp)) {
            Text(stringResource(R.string.trash_title), style = MaterialTheme.typography.titleLarge)
            Text(
                stringResource(R.string.trash_hint),
                Modifier.padding(top = 4.dp, bottom = 12.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (entries.isEmpty()) {
            Text(
                stringResource(R.string.trash_empty),
                Modifier.fillMaxWidth().padding(24.dp),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            // Leaves the message under it its room when the list fills the sheet.
            LazyColumn(Modifier.weight(1f, fill = false), contentPadding = PaddingValues(start = 24.dp, end = 12.dp, bottom = 24.dp)) {
                items(entries, key = { it.trashId }) { entry ->
                    TrashRow(entry, onRestore = { onRestore(entry) }, onDelete = { deleting = entry.trashId })
                }
            }
        }
        SnackbarHost(snackbar)
    }
    entries.find { it.trashId == deleting }?.let { entry ->
        ConfirmDialog(
            title = stringResource(R.string.trash_delete_now),
            text = stringResource(R.string.trash_delete_now_body, entry.name),
            confirm = stringResource(R.string.trash_delete_now),
            onConfirm = {
                onDeleteForever(entry)
                deleting = null
            },
            onDismiss = { deleting = null },
        )
    }
}

@Composable
private fun TrashRow(entry: TrashEntry, onRestore: () -> Unit, onDelete: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(entry.name, style = MaterialTheme.typography.titleSmall.copy(textDirection = TextDirection.Content))
            Text(
                stringResource(R.string.trash_hours_left, hoursLeft(entry.deletedAtMillis, System.currentTimeMillis())),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            TextButton(onClick = onRestore) { Text(stringResource(R.string.trash_restore)) }
            TextButton(onClick = onDelete, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error)) {
                Text(stringResource(R.string.trash_delete_now))
            }
        }
    }
}

/** Whole hours rounded up, so the last minutes still read "1 h left" rather than 0. */
internal fun hoursLeft(deletedAtMillis: Long, now: Long): Int {
    val hour = 60 * 60 * 1000L
    val remaining = deletedAtMillis + TranscriptStore.TRASH_TTL_MS - now
    return ((remaining + hour - 1) / hour).toInt().coerceIn(1, 24)
}
