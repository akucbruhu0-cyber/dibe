package app.dibe.android.data

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class TranscriptTrashTest {
    @get:Rule
    val temp = TemporaryFolder()

    private val record = TranscriptRecord(name = "Sync", sourcePath = "", createdAt = "2026-11-09T08:15:30.123Z", segments = listOf(Segment(0, 10, "hi")))
    private val day = TranscriptStore.TRASH_TTL_MS

    @Test
    fun deleteMovesToTrashOutOfHistoryAndRestoreBringsItBack() = runTest {
        val root = temp.newFolder("t")
        val store = TranscriptStore(root)
        val entry = store.save(record, null)

        store.delete(entry.id)
        assertFalse(File(root, entry.id).exists())
        assertTrue(store.entries.value.isEmpty())
        val trashed = store.trashEntries(System.currentTimeMillis()).single()
        assertEquals(entry.id, trashed.id)
        assertEquals(entry.name, trashed.name)
        assertEquals(entry.createdAtMillis, trashed.createdAtMillis)
        assertTrue(trashed.trashId.endsWith("__${entry.id}"))
        assertEquals(listOf(trashed), store.trash.value)
        assertTrue(File(root, "${TranscriptStore.TRASH}/${trashed.trashId}/${TranscriptStore.RECORD}").isFile)

        assertTrue(store.restore(trashed.trashId))
        assertEquals(listOf(entry), store.entries.value)
        assertEquals("hi", store.read(entry.id)!!.segments.single().text)
        assertTrue(store.trash.value.isEmpty())
        assertFalse(store.restore(trashed.trashId))
        assertFalse(store.restore("../t"))
    }

    @Test
    fun restoreRefusesATakenName() = runTest {
        val root = temp.newFolder("t")
        val store = TranscriptStore(root)
        val entry = store.save(record, null)
        store.delete(entry.id)
        File(root, entry.id).mkdirs()

        assertFalse(store.restore(store.trash.value.single().trashId))
        assertEquals(1, store.trash.value.size)
        assertTrue(File(root, entry.id).list()!!.isEmpty())
    }

    @Test
    fun deleteForeverAndPurgeAfterADayNotBefore() = runTest {
        val root = temp.newFolder("t")
        val store = TranscriptStore(root)
        val trash = File(root, TranscriptStore.TRASH)
        val deletedAt = System.currentTimeMillis()
        for (id in listOf("a-20260101-000000", "b-20260101-000000")) {
            File(trash, "${deletedAt}__$id").mkdirs()
            File(trash, "${deletedAt}__$id/${TranscriptStore.RECORD}").writeText("{}")
        }
        File(trash, "foreign").mkdirs()

        assertEquals(2, store.trashEntries(deletedAt + day - 1).size)
        assertTrue(store.deleteForever("${deletedAt}__a-20260101-000000"))
        assertEquals(listOf("b-20260101-000000"), store.trashEntries(deletedAt + day - 1).map { it.id })
        assertEquals(deletedAt, store.trashEntries(deletedAt + day - 1).single().deletedAtMillis)
        assertFalse(store.deleteForever(".."))

        store.purgeTrash(deletedAt + day)
        assertTrue(store.trashEntries(deletedAt + day).isEmpty())
        assertTrue(File(trash, "foreign").isDirectory)
        assertTrue(root.exists())
    }
}
