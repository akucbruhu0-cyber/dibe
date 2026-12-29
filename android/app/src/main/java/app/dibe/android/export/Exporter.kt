package app.dibe.android.export

import android.content.Context
import app.dibe.android.data.AiThreadEntry
import app.dibe.android.data.Meeting
import app.dibe.android.data.Segment
import app.dibe.android.data.TranscriptRecord
import app.dibe.android.data.jsTrim
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import app.dibe.android.ui.transcript.extractVisuals
import app.dibe.android.ui.transcript.legacyTables
import app.dibe.android.ui.transcript.visualAt
import java.io.OutputStream
import java.util.Base64

/** The desktop's nine formats (desktop/src/components/format-select.tsx). */
enum class ExportFormat(val extension: String, val mime: String) {
    TXT("txt", "text/plain"),
    SRT("srt", "application/x-subrip"),
    VTT("vtt", "text/vtt"),
    HTML("html", "text/html"),
    PDF("pdf", "application/pdf"),
    JSON("json", "application/json"),
    DOCX("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    CSV("csv", "text/csv"),
    MD("md", "text/markdown"),
}

enum class ExportContent { TRANSCRIPT, SUMMARY, BOTH }

/** Mirrors desktop `TranscriptExportOptions`. */
data class ExportOptions(
    val format: ExportFormat,
    val content: ExportContent = ExportContent.TRANSCRIPT,
    val showTimestamps: Boolean = true,
    val showSpeakers: Boolean = true,
    val speakerLabel: String = "Speaker",
    val rtl: Boolean = false,
    /** Section headings in DOCX and PDF when [content] is BOTH; the text formats always say "Transcript"/"Summary", as on the desktop. */
    val transcriptLabel: String = "Transcript",
    val summaryLabel: String = "Summary",
    /** The follow-up questions go after the summary (never without it), under [threadLabel]. */
    val includeThread: Boolean = false,
    val threadLabel: String = "Follow-up questions",
)

object Exporter {
    /** Writes [record] in [options].format to [out]; [context] is used only for PDF fonts. Blocking; [out] is left open. */
    fun export(context: Context, record: TranscriptRecord, options: ExportOptions, out: OutputStream) {
        when (options.format) {
            ExportFormat.PDF -> PdfWriter.write(context, record, options, out)
            ExportFormat.DOCX -> DocxWriter.write(record, options, out)
            else -> out.write(text(record, options).toByteArray())
        }
        out.flush()
    }

    /**
     * The text formats exactly as the desktop's `serializeTranscriptExport` writes them; for PDF and
     * DOCX, the plain preview the desktop shows for them.
     */
    fun text(record: TranscriptRecord, options: ExportOptions): String {
        // HTML draws the questions in bubbles; every other format carries them as text after the summary.
        val summary = listOf(written(record.summary ?: "", options), if (options.format == ExportFormat.HTML) "" else threadMarkdown(record, options))
            .filter { it.isNotEmpty() }.joinToString("\n\n")
        val segments = record.segments
        return when (options.format) {
            ExportFormat.MD -> markdown(segments, summary, record, options)
            ExportFormat.SRT -> srt(segments, summary, record, options)
            ExportFormat.VTT -> vtt(segments, summary, record, options)
            ExportFormat.HTML -> html(segments, summary, record, options)
            ExportFormat.JSON -> json(segments, summary, record, options)
            ExportFormat.CSV -> csv(segments, summary, record, options)
            ExportFormat.PDF, ExportFormat.DOCX ->
                listOf(record.name.jsTrim(), plainText(segments, summary, record, options)).filter { it.isNotEmpty() }.joinToString("\n\n")
            ExportFormat.TXT -> plainText(segments, summary, record, options)
        }
    }

    /** AI text as a file carries it: Markdown gets old comparisons as tables, every other format reads the stored text. */
    private fun written(text: String, options: ExportOptions) =
        (if (options.format == ExportFormat.MD) legacyTables(text) else text).jsTrim()

    private fun plainText(segments: List<Segment>, summary: String, record: TranscriptRecord, options: ExportOptions): String {
        val transcript = segments.joinToString("\n\n") { segment ->
            val metadata = segmentMetadata(segment, record, options)
            "${if (metadata.isNotEmpty()) "$metadata\n" else ""}${segment.text.jsTrim()}"
        }
        // The AI writes summaries in Markdown; plain text gets its words, not its marks.
        return sectioned(transcript, markdownToText(summary), options) { it }
    }

    private fun markdown(segments: List<Segment>, summary: String, record: TranscriptRecord, options: ExportOptions): String {
        val transcript = segments.joinToString("\n\n") { segment ->
            val metadata = segmentMetadata(segment, record, options)
            "${if (metadata.isNotEmpty()) "**$metadata**\n\n" else ""}${segment.text.jsTrim()}"
        }
        val content = sectioned(transcript, summary, options) { "## $it" }
        val title = record.name.jsTrim()
        val body = if (title.isNotEmpty()) "# $title\n\n$content" else content
        return record.meeting?.let { frontmatter(it) + body } ?: body
    }

    /** YAML for notes apps (Obsidian and the like); a JSON string literal is a valid YAML double-quoted one. */
    internal fun frontmatter(meeting: Meeting): String {
        val quoted = { value: String -> Json.encodeToString(String.serializer(), value) }
        val lines = buildList {
            add("---")
            add("date: ${meeting.start}")
            add("meeting: ${quoted(meeting.title)}")
            meeting.calendar?.let { add("calendar: ${quoted(it)}") }
            if (!meeting.attendees.isNullOrEmpty()) {
                add("attendees:")
                meeting.attendees.forEach { add("  - ${quoted(it)}") }
            }
            add("---")
        }
        return lines.joinToString("\n") + "\n\n"
    }

    private fun srt(segments: List<Segment>, summary: String, record: TranscriptRecord, options: ExportOptions): String {
        val cues = if (options.content != ExportContent.SUMMARY) {
            segments.withIndex().joinToString("\n\n") { (index, segment) ->
                "${index + 1}\n${timestamp(segment.start, segment.stop, ",", true)}\n${subtitleText(segment, record, options)}"
            }
        } else ""
        val note = if (options.content != ExportContent.TRANSCRIPT) subtitleNote(summary) else ""
        return listOf(cues, note).filter { it.isNotEmpty() }.joinToString("\n\n")
    }

    private fun vtt(segments: List<Segment>, summary: String, record: TranscriptRecord, options: ExportOptions): String {
        val cues = if (options.content != ExportContent.SUMMARY) {
            segments.joinToString("\n\n") { "${timestamp(it.start, it.stop)}\n${subtitleText(it, record, options)}" }
        } else ""
        val note = if (options.content != ExportContent.TRANSCRIPT) subtitleNote(summary) else ""
        return "WEBVTT\n\n${listOf(cues, note).filter { it.isNotEmpty() }.joinToString("\n\n")}"
    }

    private fun html(segments: List<Segment>, summary: String, record: TranscriptRecord, options: ExportOptions): String {
        // ponytail: light palette only; the desktop's dark export theme has no Android setting yet.
        val background = "#ffffff"
        val foreground = "#1a1c1f"
        val muted = "#6e6e6e"
        val primary = "#26794a" // the app's green, as on the desktop
        val bubble = "#bfe9cb" // its light green, behind each follow-up question as in a chat
        val border = "#e6e6e6"
        val direction = if (options.rtl) "rtl" else "ltr"
        val both = options.content == ExportContent.BOTH
        val transcript = segments.joinToString("\n") { segment ->
            val metadata = segmentMetadata(segment, record, options)
            val metadataHtml = if (metadata.isNotEmpty()) "<div class=\"metadata\">${escapeHtml(metadata)}</div>" else ""
            "<article class=\"segment\">$metadataHtml<p>${escapeHtml(segment.text.jsTrim()).replace(Regex("\r?\n"), "<br>")}</p></article>"
        }
        val sections = buildList {
            if (options.content != ExportContent.SUMMARY) add("<section class=\"transcript\">${if (both) "<h2>Transcript</h2>" else ""}$transcript</section>")
            // Under the page's own "Summary" heading when there is one, so the levels stay in order.
            if (options.content != ExportContent.TRANSCRIPT) {
                add("<section class=\"summary\">${if (both) "<h2>Summary</h2>" else ""}${summaryHtml(summary, if (both) 3 else 2)}</section>")
            }
            val thread = exportedThread(record, options)
            if (thread.isNotEmpty()) {
                val entries = thread.joinToString("\n") {
                    "<div class=\"question\">${escapeHtml(it.question.jsTrim()).replace(Regex("\r?\n"), "<br>")}</div>" +
                        "<div class=\"answer summary\">${summaryHtml(it.answer, 3)}</div>"
                }
                add("<section class=\"thread\"><h2>${escapeHtml(options.threadLabel)}</h2>$entries</section>")
            }
        }
        val title = record.name.jsTrim()
        // Only on a page with a table, so every other page stays byte for byte the desktop's.
        val tableStyle = if (sections.none { "<div class=\"table-wrap\">" in it }) "" else {
            ".html .table-wrap{overflow-x:auto;margin:1rem 0}.html table{border-collapse:collapse;width:100%}" +
                ".html th,.html td{padding:.45rem .7rem;border:1px solid $border;text-align:start;vertical-align:top}" +
                ".html th{background:#CDEBD5}"
        }
        val style = ":root{color-scheme:light}html,body{min-height:100%;margin:0;background:$background;color:$foreground}" +
            ".html{box-sizing:border-box;min-height:100vh;font-family:Roboto,Arial,sans-serif;max-width:1000px;margin:auto;padding:22px;line-height:1.5;background:$background;color:$foreground}" +
            ".html h1{text-align:center;color:$primary}.html h2{border-bottom:1px solid $border;padding-bottom:.35rem}.html .segment{margin-top:18px}" +
            ".html .metadata{font-size:.8rem;font-weight:600;color:$muted}.html .segment p,.html .summary p{white-space:normal}" +
            ".html .summary hr{border:0;border-top:1px solid $border;margin:1.25rem 0}" +
            ".html .summary blockquote{margin:0;padding-inline-start:1rem;border-inline-start:3px solid $border;color:$muted}" +
            ".html .summary ul,.html .summary ol{padding-inline-start:1.5rem}" +
            ".html .thread .question{width:fit-content;max-width:85%;margin:1.75rem 0 .5rem;padding:.6rem 1rem;border-radius:18px;border-start-start-radius:4px;background:$bubble;color:#1a1c1f}"
        return listOf(
            "<!doctype html>",
            "<html dir=\"$direction\">",
            "<head>",
            "<meta charset=\"utf-8\">",
            "<meta name=\"color-scheme\" content=\"light\">",
            "<title>${escapeHtml(title)}</title>",
            "<style>$style$tableStyle</style>",
            "</head>",
            "<body>",
            "<main class=\"html printable\" dir=\"$direction\">",
            if (title.isNotEmpty()) "<h1>${escapeHtml(title)}</h1>" else "",
            *sections.toTypedArray(),
            "</main>",
            "</body>",
            "</html>",
        ).filter { it.isNotEmpty() }.joinToString("\n")
    }

    /** The summary's HTML, each visual drawn as an embedded PNG (the page needs no script or network). */
    private fun summaryHtml(summary: String, topLevel: Int): String {
        val (marked, visuals) = extractVisuals(summary)
        if (visuals.isEmpty()) return markdownToHtml(summary, topLevel)
        return markdownToHtml(marked, topLevel).replace(Regex("<p>(\uE000\\d+\uE000)</p>")) { match ->
            val visual = visualAt(match.groupValues[1], visuals) ?: return@replace ""
            val png = Base64.getEncoder().encodeToString(VisualDrawing(visual, 480f).png(2f))
            "<figure class=\"visual\"><img src=\"data:image/png;base64,$png\" alt=\"${escapeHtml(visual.title)}\" style=\"width:480px;max-width:100%\"></figure>"
        }
    }

    @OptIn(ExperimentalSerializationApi::class)
    private val prettyJson = Json {
        prettyPrint = true
        prettyPrintIndent = "  "
    }

    private fun json(segments: List<Segment>, summary: String, record: TranscriptRecord, options: ExportOptions): String {
        val output = buildJsonObject {
            put("direction", if (options.rtl) "rtl" else "ltr")
            val title = record.name.jsTrim()
            if (title.isNotEmpty()) put("title", title)
            if (options.content != ExportContent.SUMMARY) {
                put("transcript", buildJsonArray {
                    for (segment in segments) {
                        add(buildJsonObject {
                            put("text", segment.text.jsTrim())
                            if (options.showTimestamps) {
                                put("start", seconds(segment.start))
                                put("stop", seconds(segment.stop))
                            }
                            if (options.showSpeakers && segment.speaker != null) {
                                put("speaker", segment.speaker + 1)
                                chosenSpeakerName(segment, record)?.let { put("speakerName", it) }
                            }
                        })
                    }
                })
            }
            if (options.content != ExportContent.TRANSCRIPT) put("summary", summary)
        }
        return prettyJson.encodeToString(JsonObject.serializer(), output)
    }

    /** Centiseconds as a JS number prints them: `1`, not `1.0`. */
    private fun seconds(centis: Long): JsonPrimitive = if (centis % 100 == 0L) JsonPrimitive(centis / 100) else JsonPrimitive(centis / 100.0)

    private fun csv(segments: List<Segment>, summary: String, record: TranscriptRecord, options: ExportOptions): String {
        val header = buildList {
            add("content")
            if (options.showTimestamps) addAll(listOf("start", "end"))
            if (options.showSpeakers) add("speaker")
            add("text")
        }
        val rows = buildList {
            if (options.content != ExportContent.SUMMARY) {
                for (segment in segments) {
                    add(buildList {
                        add("transcript")
                        if (options.showTimestamps) {
                            add(formatTimestamp(segment.start, true, "."))
                            add(formatTimestamp(segment.stop, true, "."))
                        }
                        if (options.showSpeakers) add(segment.speaker?.let { chosenSpeakerName(segment, record) ?: "${it + 1}" } ?: "")
                        add(segment.text.jsTrim())
                    })
                }
            }
            if (options.content != ExportContent.TRANSCRIPT) {
                add(buildList {
                    add("summary")
                    if (options.showTimestamps) addAll(listOf("", ""))
                    if (options.showSpeakers) add("")
                    add(summary)
                })
            }
        }
        return (listOf(header.joinToString(",")) + rows.map { row -> row.joinToString(",") { "\"${it.replace("\"", "\"\"")}\"" } })
            .joinToString("\n")
    }

    /** Follow-up questions as Markdown after the summary, as the desktop writes them. */
    private fun threadMarkdown(record: TranscriptRecord, options: ExportOptions): String {
        val thread = exportedThread(record, options)
        if (thread.isEmpty()) return ""
        return (listOf("## ${options.threadLabel}") + thread.map { "> **${it.question.jsTrim()}**\n\n${written(it.answer, options)}" }).joinToString("\n\n")
    }

    private fun sectioned(transcript: String, summary: String, options: ExportOptions, heading: (String) -> String) =
        when (options.content) {
            ExportContent.TRANSCRIPT -> transcript
            ExportContent.SUMMARY -> summary
            ExportContent.BOTH -> "${heading("Transcript")}\n\n$transcript\n\n${heading("Summary")}\n\n$summary"
        }

    /** A summary in a subtitle file: plain, and without the blank lines that would end its note. */
    private fun subtitleNote(summary: String) = "NOTE Summary\n${markdownToText(summary).replace(Regex("\n{2,}"), "\n")}"

    private fun subtitleText(segment: Segment, record: TranscriptRecord, options: ExportOptions): String {
        val prefix = speaker(segment, record, options)
        return "${if (prefix.isNotEmpty()) "[$prefix] " else ""}${segment.text.jsTrim().replace("-->", "->")}"
    }
}

/** Timestamps and speaker of one segment, joined with ` · `; empty when neither is shown. */
internal fun segmentMetadata(segment: Segment, record: TranscriptRecord, options: ExportOptions): String {
    val time = if (options.showTimestamps) timestamp(segment.start, segment.stop) else ""
    val directionalTime = if (time.isNotEmpty() && options.rtl) "⁦$time⁩" else time
    return listOf(directionalTime, speaker(segment, record, options)).filter { it.isNotEmpty() }.joinToString(" · ")
}

internal fun speaker(segment: Segment, record: TranscriptRecord, options: ExportOptions): String =
    if (options.showSpeakers && segment.speaker != null) speakerName(segment.speaker, options.speakerLabel, record.speakerNames) else ""

/** What a speaker is called on screen and in exports: the chosen name, else "Speaker N". */
internal fun speakerName(speaker: Int, label: String, names: Map<String, String>?): String =
    names?.get(speaker.toString())?.jsTrim()?.ifEmpty { null } ?: "$label ${speaker + 1}"

/** The name a user chose for a speaker, when they chose one — machine formats carry it beside the index. */
private fun chosenSpeakerName(segment: Segment, record: TranscriptRecord): String? =
    segment.speaker?.let { record.speakerNames?.get(it.toString())?.jsTrim() }?.ifEmpty { null }

private fun timestamp(start: Long, stop: Long, decimalMarker: String = ".", alwaysIncludeHours: Boolean = false) =
    "${formatTimestamp(start, alwaysIncludeHours, decimalMarker)} --> ${formatTimestamp(stop, alwaysIncludeHours, decimalMarker)}"

/** [centis] are the desktop segment unit. Negative times clamp to zero where the desktop would throw mid-export. */
internal fun formatTimestamp(centis: Long, alwaysIncludeHours: Boolean, decimalMarker: String, includeMilliseconds: Boolean = true): String {
    var milliseconds = maxOf(0L, centis) * 10
    val hours = milliseconds / 3_600_000
    milliseconds -= hours * 3_600_000
    val minutes = milliseconds / 60_000
    milliseconds -= minutes * 60_000
    val seconds = milliseconds / 1_000
    milliseconds -= seconds * 1_000
    val hoursMarker = if (alwaysIncludeHours || hours != 0L) "${hours.toString().padStart(2, '0')}:" else ""
    val result = "$hoursMarker${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}"
    return if (includeMilliseconds) "$result$decimalMarker${milliseconds.toString().padStart(3, '0')}" else result
}

/** More columns than this do not fit across an upright page. */
private const val UPRIGHT_COLUMNS = 6

/** Whether PDF and Word turn the whole document sideways: a table that goes into it has too many columns. */
internal fun hasWideTable(record: TranscriptRecord, options: ExportOptions): Boolean {
    if (options.content == ExportContent.TRANSCRIPT) return false
    val texts = listOf(record.summary.orEmpty()) + exportedThread(record, options).map { it.answer }
    return texts.any { text -> parseMarkdown(text).any { it is Block.Table && it.header.size > UPRIGHT_COLUMNS } }
}

/** The follow-up questions this export carries: none unless asked for, and never without the summary. */
internal fun exportedThread(record: TranscriptRecord, options: ExportOptions): List<AiThreadEntry> =
    if (options.includeThread && options.content != ExportContent.TRANSCRIPT) record.thread.orEmpty() else emptyList()
