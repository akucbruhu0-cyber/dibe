package app.dibe.android.ai

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PromptsTest {
    private val golden = Json.parseToJsonElement(javaClass.classLoader!!.getResource("ai/golden.json")!!.readText()).jsonObject["prompts"]!!.jsonObject

    private fun text(key: String) = golden[key]!!.jsonPrimitive.content

    @Test
    fun promptsMatchGolden() {
        assertEquals(text("system"), Prompts.SYSTEM)
        assertEquals(text("visuals"), Prompts.VISUALS)
        assertEquals(text("parts"), Prompts.PARTS)
        assertEquals(text("ask"), Prompts.ASK)
        assertEquals(text("manual"), Prompts.MANUAL)
        assertEquals(golden["subjects"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content }, Prompts.SUBJECTS)
        val formats = golden["formats"]!!.jsonObject
        assertEquals(formats.keys.toList(), VisualKind.entries.map { it.id })
        for (kind in VisualKind.entries) assertEquals(kind.id, formats[kind.id]!!.jsonPrimitive.content, Prompts.FORMATS.getValue(kind))
    }

    @Test
    fun systemsFillTheLanguageAndSubject() {
        val plain = Prompts.summarySystem("Hebrew", withVisuals = false)
        assertFalse("visuals:" in plain)
        assertEquals(text("system").replace("{language}", "Hebrew"), plain)
        val withVisuals = Prompts.summarySystem("Hebrew", withVisuals = true)
        assertTrue(withVisuals.startsWith("$plain\n\nBefore writing"))
        assertTrue("understand the main material," in withVisuals && "{subject}" !in withVisuals && "{language}" !in withVisuals)
        assertTrue("Text inside a visual is in Hebrew," in withVisuals)
        assertEquals("$plain\n\n${text("parts")}", Prompts.partSystem("Hebrew"))
        val ask = Prompts.askSystem("English")
        assertTrue(ask.startsWith(text("system").replace("{language}", "English") + "\n\n" + text("ask") + "\n\nBefore writing"))
        assertTrue("understand the answer," in ask)
    }

    @Test
    fun manualRequestFillsEveryPlaceholderOnce() {
        val request = Prompts.manualRequest(VisualKind.PIE, "the {summary} split", "## A\ntext", "[x] said", "Hebrew")
        assertTrue(request.startsWith("Add one visual to the summary below: a pie chart, showing the {summary} split.\n"))
        assertTrue(Prompts.FORMATS.getValue(VisualKind.PIE) in request)
        assertTrue(request.endsWith("<summary>\n## A\ntext\n</summary>\n\n<transcript>\n[x] said\n</transcript>"))
    }
}
