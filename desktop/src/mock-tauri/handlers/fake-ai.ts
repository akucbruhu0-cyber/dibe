// A stand-in model for mock mode: answers the AI endpoints Vibe talks to with a canned,
// streamed reply so the Summary tab, the question thread and the settings Test button can be
// tried in a browser with no key and no server.

// The score line first, as the system message asks; the chart scored 3 is dropped before it shows.
const ANSWER = `<!-- visuals: table 2, bar 3, pie 1, flow 8, timeline 3, tree 1 -->
## Overview

The team reviewed the quarter and agreed to move the launch to **Thursday** so the release notes and the website ship together.

\`\`\`dibe:flow
title: Launch day decision
Release notes ready? -> [yes] Ship Thursday
Release notes ready? -> [no] Finish the notes
Finish the notes -> [check again] Release notes ready?
Ship Thursday -> Announce on the website
\`\`\`

\`\`\`dibe:chart
type: bar
title: Open items
Website | 3
Notes | 2
\`\`\`

## Key takeaways

- Auto-export is back, written next to each recording.
- Every audio track is now mixed before transcription.
- The theme switch became two icon buttons.

## Action items

- [ ] Publish the changelog page
- [ ] Reply on the batch discussion
`

/** "Add a chart": one block of the kind asked for, under a heading of the summary above. */
const MANUAL: Record<string, string> = {
	'a table': '| Item | Owner |\n| --- | --- |\n| Changelog page | Dana |\n| Batch discussion | Avi |',
	'a bar chart': '```dibe:chart\ntype: bar\ntitle: Open items\nWebsite | 3\nNotes | 2\n```',
	'a pie chart': '```dibe:chart\ntype: pie\ntitle: Share of work\nWebsite | 60\nNotes | 40\n```',
	'a flow': '```dibe:flow\ntitle: Release\nDraft -> Review\nReview -> [approved] Publish\nReview -> [changes] Draft\n```',
	'a timeline': '```dibe:timeline\ntitle: This week\nMonday | Notes\nWednesday | Website\nThursday | Launch\n```',
	// The mock holds nothing that fits a decision tree, so the dialog's "no data" can be tried.
	'a decision tree': '',
}

export function isFakeAiUrl(url: string) {
	return /\/api\/generate$|\/chat\/completions$|api\.anthropic\.com\/v1\/messages$/.test(url)
}

/** The streamed body, one wire line per word, in the format the platform speaks. */
export function fakeAiChunks(url: string, request: string | null): Uint8Array[] {
	const encoder = new TextEncoder()
	let stream = false
	let prompt = ''
	try {
		const body = JSON.parse(request ?? '{}')
		stream = Boolean(body.stream)
		const content = body.prompt ?? body.messages?.at(-1)?.content ?? ''
		prompt = typeof content === 'string' ? content : JSON.stringify(content)
	} catch {
		// no body
	}
	const manual = /^Add one visual to the summary below: (a [a-z ]+?),/.exec(prompt)?.[1]
	const text = /Reply with the single word OK/.test(prompt)
		? 'OK'
		: manual !== undefined
			? MANUAL[manual] && `after: Key takeaways\n${MANUAL[manual]}`
			: /dictated speech/i.test(prompt)
				? 'So, I think we should move the meeting to Thursday. Does that work for everyone?'
				: /Question:/.test(prompt)
					? `<!-- visuals: table 1, bar 1, pie 1, flow 1, timeline 1, tree 1 -->\n**Thursday.** The transcript says: "move the meeting to Thursday, does that work for everyone".`
					: ANSWER
	const words = text.split(/(?<=\s)/)

	if (url.endsWith('/api/generate')) {
		if (!stream) return [encoder.encode(JSON.stringify({ response: text, done: true }))]
		return [...words.map((word) => encoder.encode(JSON.stringify({ response: word }) + '\n')), encoder.encode(JSON.stringify({ done: true }) + '\n')]
	}
	if (url.endsWith('/chat/completions')) {
		if (!stream) return [encoder.encode(JSON.stringify({ choices: [{ message: { content: text } }] }))]
		return [
			...words.map((word) => encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: word } }] })}\n\n`)),
			encoder.encode('data: [DONE]\n\n'),
		]
	}
	if (!stream) return [encoder.encode(JSON.stringify({ content: [{ text }] }))]
	return [
		encoder.encode(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start' })}\n\n`),
		...words.map((word) => encoder.encode(`data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: word } })}\n\n`)),
		encoder.encode(`data: ${JSON.stringify({ type: 'message_stop' })}\n\n`),
	]
}
