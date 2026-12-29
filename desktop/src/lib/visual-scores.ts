/**
 * The model scores each kind of visual on the answer's first line (prompts.ts, VISUALS); this is
 * where that score is kept. A kind scored 5 or less loses every block it wrote, a block that is too
 * thin to say anything (one slice, two steps) goes too, and so does a second block of a kind. Runs
 * on every streamed draft as well, so a visual that will be dropped never shows. New answers only:
 * a saved summary renders as it was written. Port of android/.../ai/VisualScores.kt.
 */

import type { VisualKind } from './ai/prompts'
import { tableAt } from './markdown-tables'
import { parseVisual, plainHeading, sectionEnd } from './visuals'

export type Scores = Partial<Record<VisualKind, number>>

const SCORE_LINE = /^\s*<!--\s*visuals:([^>]*?)-->[ \t]*\n?/
const SCORE = /(table|bar|pie|flow|timeline|tree)\s*[:=]?\s*(\d+)/gi
const FENCE = /^[ \t]*`{3,}(.*)$/
const FENCE_END = /^[ \t]*`{3,}[ \t]*$/
const DIBE = /^[ \t]*dibe[:-]([a-zA-Z]+)[ \t]*$/

interface Block {
	start: number
	end: number
	kind: VisualKind | null
	body: string
	/** A `dibe:` fence, or one whose info string is still arriving. */
	visual: boolean
	/** Not finished: an unclosed fence, or table rows before their separator. */
	open: boolean
}

function fenceKind(name: string, body: string): VisualKind | null {
	switch (name.toLowerCase()) {
		case 'chart':
			return /^\s*type\s*:\s*(pie|donut)\b/im.test(body) ? 'pie' : 'bar'
		case 'flow':
		case 'flowchart':
			return 'flow'
		case 'timeline':
			return 'timeline'
		case 'tree':
			return 'tree'
		default:
			return null
	}
}

/** Fenced visuals and Markdown tables, in order. Code in other fences is left alone. */
function blocks(lines: string[]): Block[] {
	const found: Block[] = []
	let i = 0
	while (i < lines.length) {
		const fence = FENCE.exec(lines[i])
		if (fence) {
			let end = i + 1
			while (end < lines.length && !FENCE_END.test(lines[end])) end++
			const open = end >= lines.length
			const name = DIBE.exec(fence[1])?.[1]
			const body = lines.slice(i + 1, end).join('\n')
			// `` ```dib `` on the last line may still become a visual.
			const arriving = open && 'dibe:'.startsWith(fence[1].trim().slice(0, 5))
			if (name || arriving) found.push({ start: i, end: open ? end : end + 1, kind: name ? fenceKind(name, body) : null, body, visual: true, open })
			i = open ? end : end + 1
			continue
		}
		const table = tableAt(lines, i)
		if (table) {
			found.push({ start: i, end: table.end, kind: 'table', body: lines.slice(i, table.end).join('\n'), visual: false, open: false })
			i = table.end
			continue
		}
		if (lines[i].trim().startsWith('|') || /^[ \t]*`{1,2}$/.test(lines[i])) {
			let end = i
			while (end < lines.length && (lines[end].trim().startsWith('|') || /^[ \t]*`{1,2}$/.test(lines[end]))) end++
			if (end >= lines.length) found.push({ start: i, end, kind: 'table', body: '', visual: false, open: true })
			i = end
			continue
		}
		i++
	}
	return found
}

/** Enough data for the kind to be worth drawing. `body` is a fence's body, or a table's lines. */
export function meetsMinimum(kind: VisualKind, body: string): boolean {
	if (kind === 'table') {
		const table = tableAt(body.split('\n'), 0)
		return Boolean(table && table.header.length >= 2 && table.rows.length >= 2)
	}
	const visual = parseVisual(kind === 'pie' || kind === 'bar' ? 'chart' : kind, body)
	switch (visual?.kind) {
		case 'chart':
			return visual.rows.length >= 2
		case 'flow':
			return visual.layers.flat().length >= 3
		case 'timeline':
			return visual.events.length >= 3
		case 'tree':
			return Object.values(visual.nodes).reduce((count, node) => count + node.choices.length, 0) >= 2
		default:
			return false
	}
}

function readScores(line: string): Scores {
	const scores: Scores = {}
	for (const [, kind, score] of line.matchAll(SCORE)) scores[kind.toLowerCase() as VisualKind] = Number(score)
	return scores
}

/** `lines` without the ranges in `cut`, and without the blank line each removal would leave doubled. */
function without(lines: string[], cut: Block[]) {
	const out: string[] = []
	let removed = false
	for (const [index, text] of lines.entries()) {
		if (cut.some((block) => index >= block.start && index < block.end)) {
			removed = true
			continue
		}
		if (removed && !text.trim() && (!out.length || !out[out.length - 1].trim())) continue
		removed = false
		out.push(text)
	}
	return out.join('\n')
}

/**
 * The answer without its score line and without every visual its scores (or its data) don't
 * carry. With no score line, nothing passes. While `!final` (a streamed draft), a half-written
 * score line shows nothing yet, and an unfinished block is hidden until it closes.
 */
export function applyScores(answer: string, final: boolean): { text: string; scores: Scores | null } {
	const line = SCORE_LINE.exec(answer)
	if (!line && !final) {
		const start = answer.trimStart()
		if (start.length < 4 ? '<!--'.startsWith(start) : start.startsWith('<!--') && !start.includes('-->')) return { text: '', scores: null }
	}
	const scores = line ? readScores(line[1]) : null
	if (final) console.debug('visual scores', scores)
	const lines = (line ? answer.slice(line[0].length) : answer).split('\n')
	const kept = new Set<VisualKind>()
	const cut = blocks(lines).filter((block) => {
		if (block.open && !final) return true
		// Pipes with no separator under them, at the very end: plain text after all.
		if (!block.kind || (block.open && !block.visual)) return false
		const drop = !((scores?.[block.kind] ?? 0) > 5) || kept.has(block.kind) || !meetsMinimum(block.kind, block.body)
		if (!drop) kept.add(block.kind)
		return drop
	})
	return { text: without(lines, cut).trim(), scores }
}

const AFTER = /^\s*after\s*:\s*(.*)$/im

/**
 * "Add a chart": `summary` with the one visual of `kind` that `answer` holds, at the end of the
 * section its `after:` line names, else at the end. Null when the answer holds no such visual, or
 * one too thin to draw; no score applies, the user asked for it.
 */
export function insertManualVisual(summary: string, answer: string, kind: VisualKind): string | null {
	const after = plainHeading(AFTER.exec(answer)?.[1] ?? '')
	const lines = answer.split('\n').filter((text) => !AFTER.test(text))
	const block = blocks(lines).find((candidate) => !candidate.open && candidate.kind === kind)
	if (!block || !meetsMinimum(kind, block.body)) return null
	const body = block.visual ? lines.slice(block.start, block.end) : lines.slice(block.start, block.end).filter((text) => text.trim())
	const target = summary.trimEnd().split('\n')
	const at = sectionEnd(target, after) ?? target.length
	target.splice(at, 0, '', ...body, '')
	return target.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
