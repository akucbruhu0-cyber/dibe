// @vitest-environment jsdom

import { describe, expect, it } from 'vitest'
import { domMatches, findRanges, matchRows } from './find'

/** The matched slices of the original text: what would be highlighted. */
const found = (text: string, query: string) => findRanges(text, query).map(([start, end]) => text.slice(start, end))

describe('findRanges', () => {
	it('ignores case, and finds every occurrence without overlap', () => {
		expect(found('John met JOHN', 'john')).toEqual(['John', 'JOHN'])
		expect(found('aaaa', 'aa')).toEqual(['aa', 'aa'])
	})

	// Shared with Android's TranscriptTextTest: keep them in step.
	it('ignores Hebrew points, keeping them inside the highlight', () => {
		expect(found('אמר שָׁלוֹם לכולם', 'שלום')).toEqual(['שָׁלוֹם'])
		expect(found('שלום', 'שָׁלוֹם')).toEqual(['שלום'])
	})

	it('reads Hebrew and curly quote marks as the keyboard ones, and the Hebrew hyphen as a hyphen', () => {
		expect(found('צה״ל וגם ג׳ון', 'צה"ל')).toEqual(['צה״ל'])
		expect(found('צה״ל וגם ג׳ון', "ג'ון")).toEqual(['ג׳ון'])
		expect(found('He said “no”', '"no"')).toEqual(['“no”'])
		expect(found('בית־ספר', 'בית-ספר')).toEqual(['בית־ספר'])
	})

	it('finds nothing for an empty query, or one of marks only', () => {
		expect(findRanges('שלום', '')).toEqual([])
		expect(findRanges('שלום', 'ָ')).toEqual([])
	})
})

describe('matchRows', () => {
	it('lists each occurrence by its line, in reading order', () => {
		expect(matchRows(['אין', 'כן וגם כן', 'כן'], 'כן')).toEqual([
			{ row: 1, occurrence: 0 },
			{ row: 1, occurrence: 1 },
			{ row: 2, occurrence: 0 },
		])
	})
})

describe('domMatches', () => {
	function matched(html: string, query: string) {
		const root = document.createElement('div')
		root.innerHTML = html
		return domMatches(root, query).map((range) => range.toString())
	}

	it('finds a phrase that runs across word spans, as in the live transcript', () => {
		expect(matched('<div data-live-line><span>שלום</span> <span>לכולם</span></div>', 'שלום לכולם')).toEqual(['שלום לכולם'])
	})

	it('does not join the end of one block to the start of the next', () => {
		expect(matched('<p>אב</p><p>גד</p>', 'בג')).toEqual([])
		expect(matched('<table><tbody><tr><td>אב</td><td>גד</td></tr></tbody></table>', 'בג')).toEqual([])
	})

	it('searches inside marks, and skips controls, drawings and hidden text', () => {
		expect(matched('<p>ה<strong>סיכום</strong></p>', 'הסיכום')).toEqual(['הסיכום'])
		expect(matched('<button>סוד</button><svg><text>סוד</text></svg><p aria-hidden="true">סוד</p><textarea>סוד</textarea>', 'סוד')).toEqual([])
	})
})
