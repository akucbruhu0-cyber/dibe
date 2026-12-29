// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SummaryMarkdown } from './summary-markdown'

afterEach(cleanup)

describe('SummaryMarkdown', () => {
	it('draws a table that reads in its own direction, each cell finding its own', () => {
		const { container } = render(<SummaryMarkdown text={'| גישה | Idea |\n|:--|--:|\n| **א** | logic |'} />)

		expect(container.querySelector('.md-table')?.getAttribute('dir')).toBe('rtl')
		// A cell keeps the table's direction, so its borders and alignment line up down the column;
		// only the text inside finds its own.
		for (const cell of container.querySelectorAll('th, td')) {
			expect(cell.hasAttribute('dir')).toBe(false)
			expect(cell.firstElementChild?.getAttribute('dir')).toBe('auto')
		}
		// The model's column alignment is ignored: every cell starts at its own start.
		expect(container.querySelector('td[style], td[align]')).toBeNull()
		expect(container.querySelector('td strong')?.textContent).toBe('א')
	})

	it('draws an old comparison block as a table', () => {
		const { container } = render(<SummaryMarkdown text={'```dibe:compare\nOption | Idea\nA | B\n```'} />)

		expect(container.querySelector('.md-table')?.getAttribute('dir')).toBe('ltr')
		expect(container.querySelectorAll('tbody tr')).toHaveLength(1)
		expect(container.querySelector('pre')).toBeNull()
	})

	it('leaves a single tilde as text', () => {
		const { container } = render(<SummaryMarkdown text={'בין ~5 ל-~7 דקות'} />)

		expect(container.querySelector('del')).toBeNull()
	})
})
