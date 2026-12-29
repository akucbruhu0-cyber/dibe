package app.dibe.android.ai

/** The six kinds a visual can be, in the order the score line lists them. */
enum class VisualKind(
    /** As written in the score line. */
    val id: String,
    /** As the manual request names it to the model. */
    val englishName: String,
) {
    TABLE("table", "a table"),
    BAR("bar", "a bar chart"),
    PIE("pie", "a pie chart"),
    FLOW("flow", "a flow"),
    TIMELINE("timeline", "a timeline"),
    TREE("tree", "a decision tree"),
}

/**
 * Every instruction DIBE sends a model, word for word the desktop's `lib/ai/prompts.ts` (the shared
 * contract is golden.json → `prompts`). Fixed rules ride in the system message; the user's own prompt
 * and the transcript are the request.
 */
object Prompts {
    const val SYSTEM = "You write for DIBE, an app that records and transcribes lectures and meetings. Write in {language}, in Markdown. " +
        "Output only the requested content: no introduction, no explanation, no commentary."

    const val PARTS = "This is one part of a longer recording; a later pass joins the parts. Write plain text without tables or visuals, " +
        "and keep every number, date, name and the order of steps."

    const val ASK = "Answer the question about this transcript. Be direct and specific; quote the transcript where it helps. If the transcript does not say, say so."

    const val MANUAL = "Add one visual to the summary below: {kind}, showing {request}.\n" +
        "Write the line `after: <a heading of the summary, copied exactly>` naming the section it belongs under, then the visual in this format, and nothing else. " +
        "Use only facts and numbers said in the recording. If the recording holds nothing that fits, output nothing.\n\n{format}\n\n" +
        "<summary>\n{summary}\n</summary>\n\n<transcript>\n{transcript}\n</transcript>"

    /** What [VISUALS] scores the visuals against. */
    val SUBJECTS = mapOf("summary" to "the main material", "answer" to "the answer")

    val FORMATS: Map<VisualKind, String> = linkedMapOf(
        VisualKind.TABLE to "A table: a Markdown table with at least 2 rows and 2 columns, every cell filled from the recording.",
        VisualKind.BAR to "A bar chart: amounts of one measure, at least 2 items. One row per item: label | number.\n" +
            "```dibe:chart\ntype: bar\ntitle: <title>\nLabel one | 12\nLabel two | 30\n```",
        VisualKind.PIE to "A pie chart: parts of one whole, at least 2 slices. One row per slice: label | number.\n" +
            "```dibe:chart\ntype: pie\ntitle: <title>\nPart one | 60\nPart two | 40\n```",
        VisualKind.FLOW to "A flow: a process, causes and effects, or a line of reasoning, at least 3 steps. One arrow per line. " +
            "A label in square brackets names a branch; a step may split into several, and an arrow may lead back to an earlier step. " +
            "Write each step with the same words every time.\n" +
            "```dibe:flow\ntitle: <title>\nQuestion? -> [yes] Step A\nQuestion? -> [no] Step B\nStep A -> Result\nStep B -> [try again] Question?\n```",
        VisualKind.TIMELINE to "A timeline: dates, deadlines, phases or an order of events, at least 3 events in order. One row per event: when | what | optional detail.\n" +
            "```dibe:timeline\ntitle: <title>\nWeek 1 | Kickoff | Define the scope\nWeek 2 | Draft | First version\nWeek 4 | Launch\n```",
        VisualKind.TREE to "A decision tree: a choice the listener faces, at least 2 choices. " +
            "Nodes are `id::Title` (id is one short word), an optional line of explanation, then `- Choice => id`. The first node is start.\n" +
            "```dibe:tree\ntitle: <title>\nstart::Question?\n- Option A => a\n- Option B => b\n\na::Outcome A\nWhat it means.\n\nb::Outcome B\nWhat it means.\n```",
    )

    /** The scoring rules, then every format. */
    val VISUALS = "Before writing, score how much each kind of visual would help a reader understand {subject}, from 1 to 10:\n" +
        "- 1-3: the material has no such structure.\n" +
        "- 4-5: it has some, but plain text explains it well enough.\n" +
        "- 6-7: the visual clearly saves the reader effort.\n" +
        "- 8-10: the material is this structure, or it is laid out better as this visual than as text.\n" +
        "Most recordings score 1-3 on most kinds, and the average is usually below 5. A kind the request asks for scores 10.\n\n" +
        "Write the scores as the very first line, exactly in this form, then the answer:\n" +
        "<!-- visuals: table N, bar N, pie N, flow N, timeline N, tree N -->\n\n" +
        "Add one visual of each kind that scored above 5, and none of the others. Put it right after the paragraph it explains, " +
        "in the section where it helps most. Let the text give the point and the conclusion; the visual carries the detailed data, " +
        "so the text need not repeat every number. Use only facts and numbers said in the recording; never estimate or invent them. " +
        "Text inside a visual is in {language}, and labels are short (at most 6 words).\n\nThe formats:\n\n" +
        FORMATS.values.joinToString("\n\n")

    /** Presets whose output is not a summary (a translation) get no visuals. */
    fun visualsApply(preset: String) = preset != "translate"

    fun summarySystem(language: String, withVisuals: Boolean): String =
        fill(if (withVisuals) "$SYSTEM\n\n${VISUALS.replace("{subject}", SUBJECTS.getValue("summary"))}" else SYSTEM, "language" to language)

    fun partSystem(language: String): String = fill("$SYSTEM\n\n$PARTS", "language" to language)

    fun askSystem(language: String): String =
        fill("$SYSTEM\n\n$ASK\n\n${VISUALS.replace("{subject}", SUBJECTS.getValue("answer"))}", "language" to language)

    fun manualRequest(kind: VisualKind, request: String, summary: String, transcript: String, language: String): String = fill(
        MANUAL,
        "kind" to kind.englishName, "request" to request, "format" to FORMATS.getValue(kind),
        "summary" to summary, "transcript" to transcript, "language" to language,
    )

    /** One pass, so a `{summary}` the user typed into the request stays text. */
    private fun fill(template: String, vararg values: Pair<String, String>): String {
        val map = values.toMap()
        return Regex("""\{(\w+)}""").replace(template) { match -> map[match.groupValues[1]] ?: match.value }
    }
}
