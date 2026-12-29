package app.dibe.android.ui.transcript

import androidx.annotation.StringRes
import app.dibe.android.R
import app.dibe.android.data.Segment
import app.dibe.android.data.TranscriptRecord
import app.dibe.android.export.ExportContent
import app.dibe.android.export.markdownToText

data class Match(val segment: Int, val start: Int, val end: Int)

// The matching rules are the desktop's (desktop/src/lib/find.ts): keep them in step.

/** Vowel points and cantillation, ignored because Hebrew is typed without them; the maqaf and other punctuation among them stay. */
private fun isPoint(c: Char) =
    c in '\u0591'..'\u05BD' || c == '\u05BF' || c == '\u05C1' || c == '\u05C2' || c == '\u05C4' || c == '\u05C5' || c == '\u05C7'

/** Hebrew and curly quote marks as the keyboard's, and the maqaf as a hyphen. */
private fun asTyped(c: Char) = when (c) {
    '\u05F4', '\u201C', '\u201D' -> '"'
    '\u05F3', '\u2018', '\u2019' -> '\''
    '\u05BE' -> '-'
    else -> c
}

/** [text] as it is compared, and where each of its characters sat in the original, then one past the end. */
private fun fold(text: String): Pair<String, IntArray> {
    val value = StringBuilder(text.length)
    val at = IntArray(text.length * 2 + 1) // one capital, the dotted I, lowercases to two characters
    text.forEachIndexed { index, c ->
        if (isPoint(c)) return@forEachIndexed
        for (folded in asTyped(c).lowercase()) {
            at[value.length] = index
            value.append(folded)
        }
    }
    // So a match's end also takes in the points that follow its last letter.
    at[value.length] = text.length
    return value.toString() to at
}

/** Every occurrence of [query] in [texts], without overlap, in reading order; the offsets are the original text's. */
fun findMatches(texts: List<String>, query: String): List<Match> {
    val needle = fold(query).first
    if (needle.isEmpty()) return emptyList()
    val matches = mutableListOf<Match>()
    texts.forEachIndexed { index, text ->
        val (value, at) = fold(text)
        var from = value.indexOf(needle)
        while (from >= 0) {
            matches += Match(index, at[from], at[from + needle.length])
            from = value.indexOf(needle, from + needle.length)
        }
    }
    return matches
}

/**
 * The segment being heard at [positionCs]: the last one that started by then, so a pause between
 * lines keeps the previous line lit instead of flickering off. -1 before the first line.
 */
fun activeSegment(segments: List<Segment>, positionCs: Long): Int {
    val found = segments.binarySearch { it.start.compareTo(positionCs) }
    return if (found >= 0) found else -(found + 1) - 1
}

/** Whether the first letter with a strong direction is right-to-left (Hebrew, Arabic…); null when there is none. */
fun strongRtl(text: CharSequence): Boolean? {
    for (char in text) {
        when (Character.getDirectionality(char)) {
            Character.DIRECTIONALITY_RIGHT_TO_LEFT, Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC -> return true
            Character.DIRECTIONALITY_LEFT_TO_RIGHT -> return false
        }
    }
    return null
}

/** True when the first letter with a strong direction is right-to-left. */
fun isRtlText(text: CharSequence): Boolean = strongRtl(text) == true

fun transcriptIsRtl(record: TranscriptRecord): Boolean =
    isRtlText(record.segments.asSequence().take(20).joinToString(" ") { it.text })

/**
 * The direction of an exported file. A summary on its own reads as its own words do (a Hebrew summary
 * of an English recording), judged without its Markdown; anything with the transcript follows that.
 */
fun exportIsRtl(record: TranscriptRecord, content: ExportContent): Boolean =
    record.summary?.takeIf { content == ExportContent.SUMMARY }?.let { strongRtl(markdownToText(it)) } ?: transcriptIsRtl(record)

/** Desktop `speakerName`: the chosen name, else "Speaker N". */
fun speakerName(speaker: Int, label: String, names: Map<String, String>?): String =
    names?.get(speaker.toString())?.trim()?.takeIf { it.isNotEmpty() } ?: "$label ${speaker + 1}"

/** What "Copy all" puts on the clipboard: one line per segment, speaker first when known. */
fun plainText(record: TranscriptRecord, speakerLabel: String): String =
    record.segments.joinToString("\n") { segment ->
        val text = segment.text.trim()
        segment.speaker?.let { "${speakerName(it, speakerLabel, record.speakerNames)}: $text" } ?: text
    }

/**
 * Why a transcript has no text, or not all of it; null when nothing is missing. A record that names no
 * model was never transcribed to its end: with a language the transcription was tried and failed (the
 * lines heard live may be there), without one the app died while recording.
 */
@StringRes
internal fun missingText(record: TranscriptRecord): Int? = when {
    record.transcriptionFailed -> R.string.transcript_failed
    record.segments.isNotEmpty() -> null
    record.modelPath == null -> R.string.transcript_untranscribed
    else -> R.string.transcript_empty
}
