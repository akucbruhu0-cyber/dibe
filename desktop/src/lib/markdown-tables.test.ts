import { describe, expect, it } from 'vitest'
import { markdownToHtml, markdownToText, parseMarkdown, runsText, type Block } from './markdown-blocks'
import { legacyTables, textDirection } from './markdown-tables'

// The cases shared with Android (VisualTest.kt / MarkdownTest.kt): keep them in step.

type TableBlock = Extract<Block, { type: 'table' }>

const tables = (markdown: string) => parseMarkdown(markdown).filter((block): block is TableBlock => block.type === 'table')
const cellsOf = (table: TableBlock) => ({ header: table.header.map(runsText), rows: table.rows.map((row) => row.map(runsText)) })

describe('Markdown tables', () => {
	it('reads a Hebrew table with alignment colons and bold cells', () => {
		const [table] = tables('| קטגוריה | הגדרה |\n| :--- | :--- |\n| **זמן** | משער |')
		expect(cellsOf(table)).toEqual({ header: ['קטגוריה', 'הגדרה'], rows: [['זמן', 'משער']] })
		expect(table.rows[0][0]).toEqual([{ text: 'זמן', bold: true }])
	})

	it('keeps an empty top-left header and empty first cells', () => {
		const [table] = tables('| | A | B |\n|-|-|-|\n| x | 1 | 2 |\n| | 3 | 4 |')
		expect(cellsOf(table)).toEqual({
			header: ['', 'A', 'B'],
			rows: [
				['x', '1', '2'],
				['', '3', '4'],
			],
		})
	})

	it('accepts one column, and a header with no rows', () => {
		expect(cellsOf(tables('| פריט |\n| --- |\n| א |')[0])).toEqual({ header: ['פריט'], rows: [['א']] })
		expect(cellsOf(tables('| a | b |\n|---|---|')[0])).toEqual({ header: ['a', 'b'], rows: [] })
	})

	it('keeps an escaped pipe inside its cell', () => {
		expect(cellsOf(tables('| a \\| b | c |\n|---|---|')[0]).header).toEqual(['a | b', 'c'])
	})

	it('keeps every row', () => {
		const long = ['| n |', '|---|', ...Array.from({ length: 40 }, (_, i) => `| ${i} |`)].join('\n')
		expect(tables(long)[0].rows).toHaveLength(40)
	})

	it('is not a table inside code, or when the separator does not match the header', () => {
		expect(tables('```\n| a | b |\n|---|---|\n```')).toEqual([])
		expect(tables('| a | b |\n|---|')).toEqual([])
		expect(tables('טקסט\n---')).toEqual([])
	})

	it('pads short rows and trims long ones', () => {
		expect(cellsOf(tables('| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |')[0]).rows).toEqual([
			['1', ''],
			['1', '2'],
		])
	})

	it('ends the paragraph above it, and the blank line below ends it', () => {
		expect(parseMarkdown('לפני:\n| a |\n|---|\n| 1 |\n\nאחרי').map((block) => block.type)).toEqual(['paragraph', 'table', 'paragraph'])
	})
})

describe('legacy comparison blocks', () => {
	it('become Markdown tables', () => {
		expect(legacyTables('```dibe:compare\ntitle: ח\nA | B\n1 | 2\n```')).toBe('**ח**\n\n| A | B |\n| --- | --- |\n| 1 | 2 |')
	})

	it('never merge with the text around them, and keep empty cells and pipes', () => {
		const converted = legacyTables('לפני\n```dibe:table\n| | B |\n|---|---|\n| | 2 |\n```\nאחרי')
		expect(converted).toBe('לפני\n\n|  | B |\n| --- | --- |\n|  | 2 |\n\nאחרי')
		expect(tables(converted)).toHaveLength(1)
	})

	it('leave a block that is still being written, and other visuals, alone', () => {
		const open = '```dibe:compare\nA | B'
		const chart = '```dibe:chart\ntitle: ח\nא | 1\n```'
		expect(legacyTables(open)).toBe(open)
		expect(legacyTables(chart)).toBe(chart)
	})
})

describe('table output', () => {
	it('writes plain text as one labelled list per row', () => {
		expect(markdownToText('לפני\n\n| שם | ציון |\n|---|---|\n| דנה | 90 |\n\nאחרי')).toBe('לפני\n\n• שם: דנה\n  • ציון: 90\n\nאחרי')
		expect(markdownToText('| | A | B |\n|-|-|-|\n| | 3 | 4 |')).toBe('• A: 3\n  • B: 4')
		expect(markdownToText('| a | b |\n|---|---|')).toBe('a · b')
		// A table with nothing to say leaves no gap behind.
		expect(markdownToText('a\n\n| x |\n|---|\n|  |\n\nb')).toBe('a\n\nb')
	})

	it('writes a real HTML table, directed by its own text', () => {
		const html = markdownToHtml('| שם | <b> |\n|---|---|\n| דנה | 90 |', 2)
		expect(html).toBe(
			'<div class="table-wrap"><table dir="rtl"><thead><tr><th dir="auto">שם</th><th dir="auto">&lt;b&gt;</th></tr></thead><tbody><tr><td dir="auto">דנה</td><td dir="auto">90</td></tr></tbody></table></div>',
		)
	})

	it('takes a direction from the first letter, or none', () => {
		expect(textDirection('1. Name שם')).toBe('ltr')
		expect(textDirection('90% שם')).toBe('rtl')
		expect(textDirection('12 | 30%')).toBeNull()
	})
})
