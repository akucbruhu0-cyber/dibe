package app.dibe.android.ai

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** Text files are already in the prompt ([inlineTextFiles]); only images and PDFs travel as media. */
private fun media(files: List<Attachment>) = files.filter { it.kind != AttachmentKind.TEXT }

/** Ollama's `images`, or null when there are none. */
internal fun ollamaImages(files: List<Attachment>): JsonElement? =
    media(files).takeIf { it.isNotEmpty() }?.let { images -> buildJsonArray { images.forEach { add(it.data) } } }

/** A chat message's `content`: the prompt alone, or with the media in the provider's shape (desktop client.ts). */
internal fun messageContent(platform: AiPlatform, prompt: String, files: List<Attachment>): JsonElement {
    val media = media(files)
    if (media.isEmpty()) return JsonPrimitive(prompt)
    return buildJsonArray {
        fun addText() = addJsonObject {
            put("type", "text")
            put("text", prompt)
        }
        if (platform == AiPlatform.CLAUDE) {
            for (file in media) addJsonObject {
                put("type", if (file.kind == AttachmentKind.PDF) "document" else "image")
                putJsonObject("source") {
                    put("type", "base64")
                    put("media_type", file.mime)
                    put("data", file.data)
                }
            }
            // Anthropic advises the media before the instructions that refer to it.
            addText()
        } else {
            addText()
            for (file in media) addJsonObject {
                val url = "data:${file.mime};base64,${file.data}"
                // OpenAI takes a PDF as a file part; Gemini's compatible endpoint reads any inline data through image_url.
                if (file.kind == AttachmentKind.PDF && platform != AiPlatform.GEMINI) {
                    put("type", "file")
                    putJsonObject("file") {
                        put("filename", file.name)
                        put("file_data", url)
                    }
                } else {
                    put("type", "image_url")
                    putJsonObject("image_url") { put("url", url) }
                }
            }
        }
    }
}
