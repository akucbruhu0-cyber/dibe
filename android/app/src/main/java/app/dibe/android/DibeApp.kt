package app.dibe.android

import android.app.Application
import app.dibe.android.ai.AiClient
import app.dibe.android.ai.AiTasks
import app.dibe.android.data.AttachmentStore
import app.dibe.android.data.TranscriptStore
import app.dibe.android.engine.TranscriptionEngine
import app.dibe.android.models.DeviceInfo
import app.dibe.android.models.ModelRepository
import app.dibe.android.service.Sessions
import app.dibe.android.service.autoTitle
import app.dibe.android.settings.SettingsStore
import app.dibe.android.settings.aiLanguage
import java.io.File

/** Manual DI: one instance of each, created on first use. */
class DibeApp : Application() {
    val device by lazy { DeviceInfo(this) }
    val models by lazy { ModelRepository(this, device) }
    val engine by lazy { TranscriptionEngine() }
    val store by lazy { TranscriptStore(File(filesDir, "transcripts")) }
    val attachments by lazy { AttachmentStore(store, File(filesDir, "pending-attachments"), File(cacheDir, "incoming-attachments")) }
    val settings by lazy { SettingsStore(this) }
    val ai by lazy { AiClient() }
    /** Summaries and questions outlive the screen that started them. */
    val aiTasks by lazy {
        AiTasks(store, ai, { settings.settings.value.ai }, attachments::read, afterSummary = { autoTitle(it) }, language = { aiLanguage() })
    }
    val sessions by lazy { Sessions(this) }
}

val android.content.Context.app: DibeApp get() = applicationContext as DibeApp
