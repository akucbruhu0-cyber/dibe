/**
 * The visuals a summary carries as fenced blocks, ```` ```dibe:chart ```` and so on: a few `key: value`
 * lines (title, type), then one line per row. Line-based on purpose: a small local model writes it
 * reliably and a cut-off answer still parses. Anything that doesn't read as a visual returns null and
 * is not shown. Port of android/.../ui/transcript/Visual.kt and ai/VisualPass.kt; keep them in step.
 */

import { legacyTables, splitCells as cells, textDirection } from './markdown-tables'

export interface ChartRow {
	label: string
	value: number
	/** `#rrggbb`, or null for the palette's next color. */
	color: string | null
}
export interface TimelineEvent {
	time: string
	title: string
	detail: string
}
/** An arrow between two steps, by their display names. `back` leads to an earlier step and does not shape the layers. */
export interface FlowEdge {
	from: string
	to: string
	label: string
	back: boolean
}
export interface TreeNode {
	title: string
	body: string
	choices: [label: string, target: string][]
}

export type Visual =
	| { kind: 'chart'; title: string; pie: boolean; rows: ChartRow[] }
	/** Top to bottom: each node sits one layer below its deepest parent. */
	| { kind: 'flow'; title: string; layers: string[][]; edges: FlowEdge[] }
	| { kind: 'timeline'; title: string; events: TimelineEvent[] }
	/** Starts at `start`, else the first node. */
	| { kind: 'tree'; title: string; start: string; nodes: Record<string, TreeNode> }

const MAX_ROWS = 8
const META = /^\s*(title|type|after)\s*:\s*(.*)$/i
const NUMBER = /-?\d+(?:[.,]\d+)?/
const HEX = /^#?([0-9a-fA-F]{6})$/

/** `dibe:chart` / `dibe-chart` (a fence's info string, or `language-dibe:chart`) → `chart`. */
export function visualKind(info: string): string | null {
	return /(?:^|language-)dibe[:-]([a-z]+)$/i.exec(info.trim())?.[1]?.toLowerCase() ?? null
}

export function parseVisual(kind: string, body: string): Visual | null {
	const meta: Record<string, string> = {}
	const rows: string[] = []
	for (const line of body.split('\n')) {
		if (!line.trim()) continue
		const match = META.exec(line)
		if (match && rows.length === 0) meta[match[1].toLowerCase()] = match[2].trim()
		else rows.push(line)
	}
	const title = (meta.title ?? '').replace(/^["\s]+|["\s]+$/g, '')
	switch (kind) {
		case 'chart':
			return chart(title, (meta.type ?? '').toLowerCase(), rows)
		case 'flow':
		case 'flowchart':
			return flow(title, rows)
		case 'timeline':
			return timeline(title, rows)
		case 'tree':
		case 'decision-tree':
			return tree(title, rows)
		default:
			return null
	}
}

function chart(title: string, type: string, lines: string[]): Visual | null {
	const rows: ChartRow[] = []
	for (const line of lines) {
		const parts = cells(line)
		if (parts.length < 2 || !parts[0]) continue
		const found = NUMBER.exec(parts[1])
		if (!found) continue
		const value = Number(found[0].replace(',', '.'))
		if (!(value >= 0)) continue
		const hex = parts[2] ? HEX.exec(parts[2]) : null
		rows.push({ label: parts[0], value, color: hex ? `#${hex[1]}` : null })
	}
	const shown = rows.slice(0, MAX_ROWS)
	if (!shown.length || shown.every((row) => row.value === 0)) return null
	return { kind: 'chart', title, pie: type === 'pie' || type === 'donut', rows: shown }
}

/** A node's identity without a trailing "(...)": models shorten "Fear (panic)" to "Fear" on its next line. */
const nodeKey = (name: string) => name.split(' (')[0].trim().toLowerCase()

const LABEL = /^\[([^\]]*)\]\s*(.*)$/

/** `A -> B`, `A -> [yes] B`, or a chain `A -> B -> C`; a step may split, join, or lead back. */
function flow(title: string, lines: string[]): Visual | null {
	const names = new Map<string, string>() // key -> longest spelling seen
	const arrows: { from: string; to: string; label: string }[] = []
	for (const line of lines) {
		let previous: string | null = null
		for (const [index, raw] of line.split(/->|→/).entries()) {
			const labeled = index > 0 ? LABEL.exec(raw.trim()) : null
			const name = (labeled ? labeled[2] : raw).trim().replace(/^[-•\s]+/, '')
			if (!name) continue
			const key = nodeKey(name)
			const seen = names.get(key)
			if (!seen || name.length > seen.length) names.set(key, name)
			if (previous !== null && previous !== key && !arrows.some((a) => a.from === previous && a.to === key && a.label === (labeled?.[1].trim() ?? '')))
				arrows.push({ from: previous, to: key, label: labeled?.[1].trim() ?? '' })
			previous = key
		}
	}
	if (names.size < 2) return null
	// In order of writing, an arrow to a step that already leads here closes a loop: it goes back.
	const next = new Map<string, string[]>()
	const reaches = (from: string, to: string, seen = new Set<string>()): boolean =>
		from === to || (!seen.has(from) && (seen.add(from), (next.get(from) ?? []).some((step) => reaches(step, to, seen))))
	const edges = arrows.map((arrow) => {
		const back = reaches(arrow.to, arrow.from)
		if (!back) next.set(arrow.from, [...(next.get(arrow.from) ?? []), arrow.to])
		return { ...arrow, back }
	})
	// Longest-path layering over the forward arrows, which form no cycle.
	const layer = new Map([...names.keys()].map((key) => [key, 0]))
	for (let round = 0; round < names.size; round++) {
		for (const edge of edges) if (!edge.back && layer.get(edge.to)! < layer.get(edge.from)! + 1) layer.set(edge.to, layer.get(edge.from)! + 1)
	}
	const byLayer = new Map<number, string[]>()
	for (const [key, name] of names) byLayer.set(layer.get(key)!, [...(byLayer.get(layer.get(key)!) ?? []), name])
	return {
		kind: 'flow',
		title,
		layers: [...byLayer.entries()].sort(([a], [b]) => a - b).map(([, list]) => list),
		edges: edges.map((edge) => ({ ...edge, from: names.get(edge.from)!, to: names.get(edge.to)! })),
	}
}

type Flow = Extract<Visual, { kind: 'flow' }>

/**
 * What every renderer writes inside a step's box besides its name: the labels on the arrows into it
 * (with their source when the layer above holds more than that one step), and each arrow back.
 */
export function flowNotes(visual: Flow, name: string, level: number): { into: string; back: string[] } {
	const above = visual.layers[level - 1] ?? []
	const into = visual.edges
		.filter((edge) => !edge.back && edge.to === name && edge.label)
		.map((edge) => (above.length === 1 && above[0] === edge.from ? edge.label : `${edge.from}: ${edge.label}`))
	const back = visual.edges.filter((edge) => edge.back && edge.from === name).map((edge) => `↩ ${edge.label ? `${edge.label}: ` : ''}${edge.to}`)
	return { into: into.join(' · '), back }
}

function timeline(title: string, lines: string[]): Visual | null {
	const events: TimelineEvent[] = []
	for (const line of lines) {
		const parts = cells(line)
		if (parts.length >= 3) events.push({ time: parts[0], title: parts[1], detail: parts.slice(2).join(' | ') })
		else if (parts.length === 2) events.push({ time: parts[0], title: parts[1], detail: '' })
	}
	return events.length ? { kind: 'timeline', title, events: events.slice(0, MAX_ROWS * 2) } : null
}

// Ids in any script: a Hebrew summary gets Hebrew ids, and an ASCII-only id dropped the whole tree.
const NODE = /^\s*([\p{L}\p{N}_-]+)\s*::\s*(.*)$/u
const CHOICE = /^\s*[-*]\s*(.+?)\s*=>\s*([\p{L}\p{N}_-]+)\s*$/u

function tree(title: string, lines: string[]): Visual | null {
	const nodes: Record<string, TreeNode> = {}
	let id: string | null = null
	let heading = ''
	let body: string[] = []
	let choices: [string, string][] = []
	const close = () => {
		if (id) nodes[id] = { title: heading, body: body.join(' ').trim(), choices }
		body = []
		choices = []
	}
	for (const line of lines) {
		const node = NODE.exec(line)
		const choice = CHOICE.exec(line)
		if (node) {
			close()
			id = node[1]
			heading = node[2].trim()
		} else if (choice && id) choices.push([choice[1], choice[2]])
		else if (line.trim() && id) body.push(line.trim())
	}
	close()
	const ids = Object.keys(nodes)
	if (!ids.length || ids.every((key) => nodes[key].choices.length === 0)) return null
	return { kind: 'tree', title, start: 'start' in nodes ? 'start' : ids[0], nodes }
}

/** Every ```` ```dibe:… ```` block, closed. */
const FENCED = /^[ \t]*`{3,}[ \t]*dibe[:-]([a-zA-Z]+)[ \t]*\n([\s\S]*?)\n[ \t]*`{3,}[ \t]*$/gm

const plainNumber = (value: number) => String(value)

function asMarkdown(visual: Visual): string {
	const lines: string[] = []
	if (visual.title.trim()) lines.push(`**${visual.title}**`)
	switch (visual.kind) {
		case 'chart': {
			const total = visual.rows.reduce((sum, row) => sum + row.value, 0)
			for (const row of visual.rows) lines.push(`- ${row.label}: ${plainNumber(row.value)}${visual.pie ? ` (${Math.round((row.value / total) * 100)}%)` : ''}`)
			break
		}
		case 'flow':
			visual.layers.forEach((names, level) => {
				lines.push(`${level + 1}. ${names.join(' · ')}`)
				for (const name of names) {
					const { into, back } = flowNotes(visual, name, level)
					const owner = names.length > 1 ? `${name}: ` : ''
					if (into) lines.push(`  - ${into} → ${name}`)
					for (const note of back) lines.push(`  - ${owner}${note}`)
				}
			})
			break
		case 'timeline':
			for (const event of visual.events) lines.push(`- **${event.time}** ${event.title}${event.detail.trim() ? `: ${event.detail}` : ''}`)
			break
		case 'tree':
			for (const node of Object.values(visual.nodes)) {
				lines.push(`- **${node.title}**${node.body.trim() ? ` ${node.body}` : ''}`)
				for (const [label, target] of node.choices) lines.push(`  - ${label} → ${visual.nodes[target]?.title ?? target}`)
			}
			break
	}
	return lines.join('\n')
}

/** [markdown] with every visual written out as plain Markdown, for files that can't draw it. */
export function visualsAsMarkdown(markdown: string): string {
	return legacyTables(markdown).replace(FENCED, (_, kind: string, body: string) => {
		const visual = parseVisual(kind.toLowerCase(), body)
		return visual ? asMarkdown(visual) : ''
	})
}

/**
 * The summary with each visual swapped for a marker paragraph, and the visuals in order. A file
 * renderer parses the whole text at once (heading sizes are ranked across all of it) and draws a
 * visual wherever a paragraph is exactly its marker. A block that doesn't parse is dropped.
 */
export function withVisualMarks(markdown: string): { text: string; visuals: Visual[] } {
	const visuals: Visual[] = []
	const text = legacyTables(markdown).replace(FENCED, (_, kind: string, body: string) => {
		const visual = parseVisual(kind.toLowerCase(), body)
		if (!visual) return ''
		visuals.push(visual)
		return `\n${visualMark(visuals.length - 1)}\n`
	})
	return { text, visuals }
}

export const visualMark = (index: number) => `@@dibe-visual-${index}@@`

/** The visual a paragraph stands for, when its whole text is a marker. */
export function markedVisual(paragraph: string, visuals: Visual[]): Visual | null {
	const match = /^@@dibe-visual-(\d+)@@$/.exec(paragraph.trim())
	return match ? (visuals[Number(match[1])] ?? null) : null
}

/** The visual's own direction, from its first strong letter: a Hebrew chart in an English UI still reads right to left. */
export function visualDirection(visual: Visual): 'rtl' | 'ltr' | null {
	const text =
		visual.title +
		(visual.kind === 'chart'
			? visual.rows.map((row) => row.label).join()
			: visual.kind === 'flow'
				? visual.layers.flat().join()
				: visual.kind === 'timeline'
					? visual.events.map((event) => event.title).join()
					: Object.values(visual.nodes).map((node) => node.title).join())
	return textDirection(text)
}

/** Presets whose output is not a summary get no visuals. */
export const visualsApply = (prompt: string) => !/^[\s\S]{0,200}\bTranslate this transcript\b/.test(prompt)

/** A `#` heading, or a line that is only bold (`**Key points:**`), which models often write instead. */
const HEADING = /^\s{0,3}(?:#{1,6}\s+(.*?)\s*#*|\*\*([^*]+?)\*\*\s*:?|__([^_]+?)__\s*:?)\s*$/
/** A heading's text as `after:` lines are matched against it. */
export const plainHeading = (text: string) => text.replace(/[*_`#]/g, '').trim().replace(/:$/, '').trim().toLowerCase()

/** The line index just before the heading after the one matching `after` (see `plainHeading`), or null. */
export function sectionEnd(lines: string[], after: string): number | null {
	if (!after) return null
	const start = lines.findIndex((line) => {
		const heading = HEADING.exec(line)
		if (!heading) return false
		const text = plainHeading(heading[1] ?? heading[2] ?? heading[3] ?? '')
		return text !== '' && (text === after || text.includes(after) || after.includes(text))
	})
	if (start < 0) return null
	let end = start + 1
	while (end < lines.length && !HEADING.test(lines[end])) end++
	return end
}
