/**
 * Every instruction DIBE gives the model about how to answer. The fixed rules go in the system
 * message; the user's prompt and the transcript are the user message. Word for word the same as
 * android/.../ai/Prompts.kt: both are checked against android/app/src/test/resources/ai/golden.json.
 */

export type VisualKind = 'table' | 'bar' | 'pie' | 'flow' | 'timeline' | 'tree'
export const VISUAL_KINDS: VisualKind[] = ['table', 'bar', 'pie', 'flow', 'timeline', 'tree']

export const SYSTEM =
	'You write for DIBE, an app that records and transcribes lectures and meetings. Write in {language}, in Markdown. Output only the requested content: no introduction, no explanation, no commentary.'

export const FORMATS: Record<VisualKind, string> = {
	table: 'A table: a Markdown table with at least 2 rows and 2 columns, every cell filled from the recording.',
	bar: `A bar chart: amounts of one measure, at least 2 items. One row per item: label | number.
\`\`\`dibe:chart
type: bar
title: <title>
Label one | 12
Label two | 30
\`\`\``,
	pie: `A pie chart: parts of one whole, at least 2 slices. One row per slice: label | number.
\`\`\`dibe:chart
type: pie
title: <title>
Part one | 60
Part two | 40
\`\`\``,
	flow: `A flow: a process, causes and effects, or a line of reasoning, at least 3 steps. One arrow per line. A label in square brackets names a branch; a step may split into several, and an arrow may lead back to an earlier step. Write each step with the same words every time.
\`\`\`dibe:flow
title: <title>
Question? -> [yes] Step A
Question? -> [no] Step B
Step A -> Result
Step B -> [try again] Question?
\`\`\``,
	timeline: `A timeline: dates, deadlines, phases or an order of events, at least 3 events in order. One row per event: when | what | optional detail.
\`\`\`dibe:timeline
title: <title>
Week 1 | Kickoff | Define the scope
Week 2 | Draft | First version
Week 4 | Launch
\`\`\``,
	tree: `A decision tree: a choice the listener faces, at least 2 choices. Nodes are \`id::Title\` (id is one short word), an optional line of explanation, then \`- Choice => id\`. The first node is start.
\`\`\`dibe:tree
title: <title>
start::Question?
- Option A => a
- Option B => b

a::Outcome A
What it means.

b::Outcome B
What it means.
\`\`\``,
}

export const VISUALS = `Before writing, score how much each kind of visual would help a reader understand {subject}, from 1 to 10:
- 1-3: the material has no such structure.
- 4-5: it has some, but plain text explains it well enough.
- 6-7: the visual clearly saves the reader effort.
- 8-10: the material is this structure, or it is laid out better as this visual than as text.
Most recordings score 1-3 on most kinds, and the average is usually below 5. A kind the request asks for scores 10.

Write the scores as the very first line, exactly in this form, then the answer:
<!-- visuals: table N, bar N, pie N, flow N, timeline N, tree N -->

Add one visual of each kind that scored above 5, and none of the others. Put it right after the paragraph it explains, in the section where it helps most. Let the text give the point and the conclusion; the visual carries the detailed data, so the text need not repeat every number. Use only facts and numbers said in the recording; never estimate or invent them. Text inside a visual is in {language}, and labels are short (at most 6 words).

The formats:

${VISUAL_KINDS.map((kind) => FORMATS[kind]).join('\n\n')}`

export const PARTS =
	'This is one part of a longer recording; a later pass joins the parts. Write plain text without tables or visuals, and keep every number, date, name and the order of steps.'

export const ASK = 'Answer the question about this transcript. Be direct and specific; quote the transcript where it helps. If the transcript does not say, say so.'

export const MANUAL = `Add one visual to the summary below: {kind}, showing {request}.
Write the line \`after: <a heading of the summary, copied exactly>\` naming the section it belongs under, then the visual in this format, and nothing else. Use only facts and numbers said in the recording. If the recording holds nothing that fits, output nothing.

{format}

<summary>
{summary}
</summary>

<transcript>
{transcript}
</transcript>`

export const SUBJECTS = { summary: 'the main material', answer: 'the answer' }

/** What `{kind}` reads as in a manual request; the same words as Android's. */
const KIND_NAMES: Record<VisualKind, string> = {
	table: 'a table',
	bar: 'a bar chart',
	pie: 'a pie chart',
	flow: 'a flow',
	timeline: 'a timeline',
	tree: 'a decision tree',
}

/** One pass over the template, so a value that happens to hold `{summary}` or `$&` stays as written. */
function fill(template: string, values: Record<string, string>) {
	return template.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole)
}

export function summarySystem(language: string, withVisuals: boolean) {
	const system = fill(SYSTEM, { language })
	return withVisuals ? `${system}\n\n${fill(VISUALS, { language, subject: SUBJECTS.summary })}` : system
}

/** For each part of a long transcript: plain text, every fact kept; the final pass draws. */
export function partSystem(language: string) {
	return `${fill(SYSTEM, { language })}\n\n${PARTS}`
}

export function askSystem(language: string) {
	return `${fill(SYSTEM, { language })}\n\n${ASK}\n\n${fill(VISUALS, { language, subject: SUBJECTS.answer })}`
}

/** The user message of "Add a chart"; its system message is `SYSTEM` alone. */
export function manualRequest(kind: VisualKind, request: string, summary: string, transcript: string, language: string) {
	return fill(MANUAL, { kind: KIND_NAMES[kind], request, format: FORMATS[kind], summary, transcript, language })
}

export const manualSystem = (language: string) => fill(SYSTEM, { language })
