import { describe, expect, it } from 'vitest'
import { markedVisual, parseVisual, withVisualMarks, visualDirection, visualKind, visualsApply, visualsAsMarkdown, type Visual } from './visuals'
import { parseMarkdown } from './markdown-blocks'

/** The same cases as android/.../VisualTest.kt, so both apps read a summary the same way. */
describe('visuals', () => {
	it('reads chart rows, colors and loose numbers', () => {
		const chart = parseVisual('chart', 'type: pie\ntitle: "גישות"\nלוגית | 20 | #007AFF\nמקודדת | 30%\nפרגמטית | 50\nשבור | אין מספר') as Extract<Visual, { kind: 'chart' }>
		expect(chart.pie).toBe(true)
		expect(chart.title).toBe('גישות')
		expect(chart.rows.map((row) => row.value)).toEqual([20, 30, 50])
		expect(chart.rows[0].color).toBe('#007AFF')
		expect(parseVisual('chart', 'title: ריק\nאין | כלום')).toBeNull()
	})

	it('unifies shortened flow names and layers branches', () => {
		const flow = parseVisual('flow', 'title: אבולוציה\nתגובה פיזיולוגית -> הבעת רגש (פחד/הפתעה)\nהבעת רגש -> ביטוי כנות\nהבעת רגש -> סמן העצמה')
		expect(flow).toMatchObject({ layers: [['תגובה פיזיולוגית'], ['הבעת רגש (פחד/הפתעה)'], ['ביטוי כנות', 'סמן העצמה']] })
		expect((parseVisual('flow', 'A -> B\nB -> A') as Extract<Visual, { kind: 'flow' }>).layers.flat()).toHaveLength(2)
	})

	it('reads branches with labels, and arrows back to an earlier step', () => {
		const flow = parseVisual('flow', 'Q? -> [yes] A\nQ? → [no] B\nA -> Done\nB -> [again] Q?') as Extract<Visual, { kind: 'flow' }>
		expect(flow.layers).toEqual([['Q?'], ['A', 'B'], ['Done']])
		expect(flow.edges).toEqual([
			{ from: 'Q?', to: 'A', label: 'yes', back: false },
			{ from: 'Q?', to: 'B', label: 'no', back: false },
			{ from: 'A', to: 'Done', label: '', back: false },
			{ from: 'B', to: 'Q?', label: 'again', back: true },
		])
		expect(visualsAsMarkdown('```dibe:flow\nQ? -> [yes] A\nQ? -> [no] B\nB -> [again] Q?\n```')).toBe(
			'1. Q?\n2. A · B\n  - yes → A\n  - no → B\n  - B: ↩ again: Q?',
		)
	})

	it('still reads an old two-step flow without labels', () => {
		expect(parseVisual('flow', 'title: ישן\nא -> ב')).toEqual({
			kind: 'flow',
			title: 'ישן',
			layers: [['א'], ['ב']],
			edges: [{ from: 'א', to: 'ב', label: '', back: false }],
		})
	})

	it('reads trees and timelines', () => {
		const tree = parseVisual('tree', 'start::מהו המוקד?\n- תיאוריה => t\n- שטח => e\n\nt::סקירה\nהשוואת מודלים.\n\ne::ראיונות') as Extract<Visual, { kind: 'tree' }>
		expect(tree.start).toBe('start')
		expect(tree.nodes.start.choices).toEqual([
			['תיאוריה', 't'],
			['שטח', 'e'],
		])
		expect(tree.nodes.t.body).toBe('השוואת מודלים.')
		expect(parseVisual('timeline', 'שבועיים | גיבוש | בחירת מאמרים\nסוף הסמסטר | הגשה')).toMatchObject({ events: [{}, { time: 'סוף הסמסטר', title: 'הגשה', detail: '' }] })
		// A comparison is a Markdown table now, not a visual (see markdown-tables).
		expect(parseVisual('compare', 'a | b\n1 | 2')).toBeNull()
	})

	it('knows a visual fence and its direction', () => {
		expect(visualKind('language-dibe:chart')).toBe('chart')
		expect(visualKind('dibe-flow')).toBe('flow')
		expect(visualKind('python')).toBeNull()
		expect(visualDirection(parseVisual('chart', 'title: 2026\nעברית | 1')!)).toBe('rtl')
		expect(visualDirection(parseVisual('chart', 'English | 1')!)).toBe('ltr')
	})

	it('reads Hebrew tree ids', () => {
		const tree = parseVisual('tree', 'התחלה::לבחור?\n- כן => אישור\n\nאישור::ממשיכים')
		expect(tree?.kind === 'tree' && tree.nodes['התחלה'].choices).toEqual([['כן', 'אישור']])
	})

	it('writes visuals out for exports, and splits them for drawing', () => {
		const summary = 'לפני\n```dibe:chart\ntype: pie\ntitle: ח\nא | 1\nב | 3\n```\nאחרי'
		expect(visualsAsMarkdown(summary)).toBe('לפני\n**ח**\n- א: 1 (25%)\n- ב: 3 (75%)\nאחרי')
		expect(parseMarkdown(summary).map((block) => block.type)).toEqual(['paragraph', 'bullet', 'bullet'])
		const marked = withVisualMarks(summary)
		expect(marked.visuals).toHaveLength(1)
		const blocks = parseMarkdown(marked.text)
		expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'paragraph', 'paragraph'])
		expect(blocks[1].type === 'paragraph' && markedVisual(blocks[1].runs.map((run) => run.text).join(''), marked.visuals)).toMatchObject({ kind: 'chart', pie: true })
	})

	it('skips the translate preset', () => {
		expect(visualsApply('Output only…\n\nTranslate this transcript into {language}')).toBe(false)
		expect(visualsApply('Write a concise summary of this transcript')).toBe(true)
	})
})

describe('visuals in exported files', () => {
	const summary = '### גישות\n\n```dibe:chart\ntype: pie\ntitle: התפלגות\nלוגית | 20\nפרגמטית | 80\n```\n\nסוף.'
	const options = { content: 'summary' as const, showTimestamps: false, showSpeakers: false, speakerLabel: 'S', title: 't', direction: 'rtl' as const }

	it('draws them as inline SVG in HTML, so the export preview shows them too', async () => {
		const { serializeTranscriptExport } = await import('./transcript-export')
		const html = serializeTranscriptExport('html', [], summary, options)
		expect(html).toContain('<figure class="visual"><svg')
		expect(html).toContain('התפלגות')
		expect(html).toContain('20%')
		expect(html).not.toContain('dibe-visual')
		expect(html).not.toContain('```')
		// Still the summary's own heading and closing line around it.
		expect(html.indexOf('גישות')).toBeLessThan(html.indexOf('<svg'))
		expect(html.indexOf('סוף.')).toBeGreaterThan(html.indexOf('</svg>'))
	})

	it('embeds them as pictures in Word', async () => {
		const { toDocx } = await import('./docx')
		const { unzipSync } = await import('fflate')
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
		const blob = await toDocx('t', [], 'rtl', 'S', { content: 'summary', summary, drawVisual: async () => ({ png, width: 640, height: 300 }) })
		const files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
		expect(Object.keys(files).some((name) => name.startsWith('word/media/') && name.endsWith('.png'))).toBe(true)
		const xml = new TextDecoder().decode(files['word/document.xml'])
		expect(xml).toContain('<w:drawing>')
		expect(xml).not.toContain('dibe-visual')
	})

	it('writes them out as lists in Word when nothing can draw them', async () => {
		const { toDocx } = await import('./docx')
		const { unzipSync } = await import('fflate')
		const blob = await toDocx('t', [], 'rtl', 'S', { content: 'summary', summary })
		const xml = new TextDecoder().decode(unzipSync(new Uint8Array(await blob.arrayBuffer()))['word/document.xml'])
		expect(xml).toContain('לוגית: 20 (20%)')
		expect(xml).not.toContain('<w:drawing>')
	})
})
