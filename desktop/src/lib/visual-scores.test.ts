import { describe, expect, it, vi } from 'vitest'
import { applyScores, insertManualVisual, meetsMinimum } from './visual-scores'

const line = (scores: string) => `<!-- visuals: ${scores} -->\n`
const all = (score: number) => line(`table ${score}, bar ${score}, pie ${score}, flow ${score}, timeline ${score}, tree ${score}`)
const flow = '```dibe:flow\ntitle: ז\nא -> ב\nב -> ג\n```'
const pie = '```dibe:chart\ntype: pie\nא | 1\nב | 3\n```'
const bar = '```dibe:chart\ntype: bar\nא | 1\nב | 3\n```'
const table = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'
const timeline = '```dibe:timeline\nמחר | א\nמחרתיים | ב\nבשבוע הבא | ג\n```'

vi.spyOn(console, 'debug').mockImplementation(() => {})

describe('applyScores', () => {
	it('strips the score line and reads it', () => {
		expect(applyScores(`${line('table 2, bar=1, pie: 1, flow 7, timeline 6, tree 1')}## א\n\nטקסט`, true)).toEqual({
			text: '## א\n\nטקסט',
			scores: { table: 2, bar: 1, pie: 1, flow: 7, timeline: 6, tree: 1 },
		})
	})

	it('drops a flow scored 4 with its blank line, keeps one scored 7', () => {
		expect(applyScores(`${line('flow 4')}לפני\n\n${flow}\n\nאחרי`, true).text).toBe('לפני\n\nאחרי')
		expect(applyScores(`${line('flow 7')}לפני\n\n${flow}\n\nאחרי`, true).text).toBe(`לפני\n\n${flow}\n\nאחרי`)
	})

	it('tells a pie from a bar by its type', () => {
		expect(applyScores(`${line('pie 8, bar 2')}${pie}\n\n${bar}`, true).text).toBe(pie)
		expect(applyScores(`${line('pie 2, bar 8')}${pie}\n\n${bar}`, true).text).toBe(bar)
	})

	it('keeps a table only above 5', () => {
		expect(applyScores(`${line('table 5')}א\n\n${table}\n\nב`, true).text).toBe('א\n\nב')
		expect(applyScores(`${line('table 6')}א\n\n${table}\n\nב`, true).text).toBe(`א\n\n${table}\n\nב`)
	})

	it('keeps the first block of a kind only', () => {
		expect(applyScores(`${all(9)}${flow}\n\nבין\n\n${flow.replace('ז', 'שני')}`, true).text).toBe(`${flow}\n\nבין`)
	})

	it('keeps no visuals or tables when the score line is missing', () => {
		expect(applyScores(`א\n\n${table}\n\n${pie}\n\nב`, true)).toEqual({ text: 'א\n\nב', scores: null })
	})

	it('shows nothing of a score line still being written', () => {
		expect(applyScores('', false).text).toBe('')
		expect(applyScores(' <!', false).text).toBe('')
		expect(applyScores('<!-- visuals: tab', false).text).toBe('')
		expect(applyScores(`${all(9)}## כו`, false).text).toBe('## כו')
	})

	it('hides a fence still open at the end of a draft', () => {
		expect(applyScores(`${all(9)}לפני\n\n\`\`\`dibe:chart\ntype: pie\nא | 1`, false).text).toBe('לפני')
		expect(applyScores(`${all(9)}לפני\n\n\`\`\``, false).text).toBe('לפני')
		expect(applyScores(`${all(2)}לפני\n\n| a | b |\n| --`, false).text).toBe('לפני')
	})

	it('drops visuals that do not meet their minimum, whatever the score', () => {
		expect(applyScores(`${all(9)}א\n\n\`\`\`dibe:flow\nא -> ב\n\`\`\``, true).text).toBe('א')
		expect(applyScores(`${all(9)}א\n\n\`\`\`dibe:timeline\nמחר | א\nמחרתיים | ב\n\`\`\``, true).text).toBe('א')
		expect(applyScores(`${all(9)}${timeline}`, true).text).toBe(timeline)
	})
})

describe('meetsMinimum', () => {
	it('counts what each kind needs', () => {
		expect(meetsMinimum('pie', 'type: pie\nא | 1')).toBe(false)
		expect(meetsMinimum('bar', 'א | 1\nב | 2')).toBe(true)
		expect(meetsMinimum('table', '| a | b |\n| --- | --- |\n| 1 | 2 |')).toBe(false)
		expect(meetsMinimum('table', '| a |\n| --- |\n| 1 |\n| 2 |')).toBe(false)
		expect(meetsMinimum('table', table)).toBe(true)
		expect(meetsMinimum('tree', 'start::ש?\n- כן => a\n\na::א')).toBe(false)
		expect(meetsMinimum('tree', 'start::ש?\n- כן => a\n- לא => b\n\na::א\n\nb::ב')).toBe(true)
	})
})

describe('insertManualVisual', () => {
	const summary = 'פתיחה.\n\n### גישות מרכזיות\n\n- אחת\n\n### **תובנות**\n\n- שתיים'

	it('puts the visual at the end of the section its after: line names', () => {
		const merged = insertManualVisual(summary, `after: גישות מרכזיות\n${pie}`, 'pie')!
		expect(merged.indexOf('```dibe:chart')).toBeGreaterThan(merged.indexOf('- אחת'))
		expect(merged.indexOf('```dibe:chart')).toBeLessThan(merged.indexOf('### **תובנות**'))
		expect(merged).not.toContain('after:')
		// Under a bold-only heading too, and with after: written inside the fence.
		const bold = insertManualVisual('**סקירה:**\n\nטקסט.\n\n**החלטות**\n\n- אחת', '```dibe:flow\nafter: סקירה\nא -> ב\nב -> ג\n```', 'flow')!
		expect(bold.indexOf('```dibe:flow')).toBeLessThan(bold.indexOf('**החלטות**'))
		expect(bold).not.toContain('after:')
	})

	it('appends when no heading matches', () => {
		expect(insertManualVisual(summary, `after: אין כזו\n${bar}`, 'bar')).toBe(`${summary}\n\n${bar}`)
	})

	it('refuses a visual too thin, or of another kind', () => {
		expect(insertManualVisual(summary, 'after: תובנות\n```dibe:chart\ntype: pie\nא | 1\n```', 'pie')).toBeNull()
		expect(insertManualVisual(summary, `after: תובנות\n${bar}`, 'pie')).toBeNull()
		expect(insertManualVisual(summary, '', 'pie')).toBeNull()
	})

	it('inserts a table under its heading', () => {
		const merged = insertManualVisual(summary, `after: תובנות\n\n${table}`, 'table')!
		expect(merged).toBe(`${summary}\n\n${table}`)
		expect(insertManualVisual(summary, `after: גישות\n${table}`, 'table')).toContain(`- אחת\n\n${table}\n\n### **תובנות**`)
	})
})
