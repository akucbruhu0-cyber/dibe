// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import { FindScope, useFindSource, type FindSource } from './find-bar'

afterEach(cleanup)

/** On a Hebrew layout the F key types "כ"; only the physical key says which shortcut was meant. */
const openFind = () => fireEvent.keyDown(window, { key: 'כ', code: 'KeyF', ctrlKey: true })
const box = () => screen.getByRole('searchbox') as HTMLInputElement
const type = (value: string) => fireEvent.change(box(), { target: { value } })
const counter = () => screen.getByRole('status').textContent

describe('FindScope', () => {
	it('opens on the physical F key, counts, steps both ways, and closes', async () => {
		render(
			<FindScope>
				<p>שלום לכולם</p>
				<p>ושוב שלום</p>
			</FindScope>,
		)
		expect(screen.queryByRole('searchbox')).toBeNull()

		openFind()
		type('שלום')
		await waitFor(() => expect(counter()).toBe('1/2'))
		fireEvent.keyDown(box(), { key: 'Enter' })
		expect(counter()).toBe('2/2')
		fireEvent.keyDown(box(), { key: 'Enter' })
		expect(counter()).toBe('1/2')
		fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true })
		expect(counter()).toBe('2/2')
		fireEvent.keyDown(window, { code: 'KeyG', ctrlKey: true })
		expect(counter()).toBe('1/2')

		type('אין כזה')
		await waitFor(() => expect(counter()).toBe(m.noMatches()))

		fireEvent.keyDown(box(), { key: 'Escape' })
		expect(screen.queryByRole('searchbox')).toBeNull()
	})

	it('counts text that arrives while open, without moving the reader', async () => {
		const onReveal = vi.fn()
		const view = (lines: string[]) => (
			<FindScope onReveal={onReveal}>
				{lines.map((line, i) => (
					<p key={i}>{line}</p>
				))}
			</FindScope>
		)
		const { rerender } = render(view(['מילה']))
		openFind()
		type('מילה')
		await waitFor(() => expect(counter()).toBe('1/1'))
		const reveals = onReveal.mock.calls.length

		await act(async () => rerender(view(['מילה', 'עוד מילה'])))

		await waitFor(() => expect(counter()).toBe('1/2'))
		expect(onReveal).toHaveBeenCalledTimes(reveals)
	})

	it('does not jump to the first match of a search that found nothing when it was typed', async () => {
		const onReveal = vi.fn()
		const view = (line: string) => (
			<FindScope onReveal={onReveal}>
				<p>{line}</p>
			</FindScope>
		)
		const { rerender } = render(view('עוד לא'))
		openFind()
		type('הגיע')
		await waitFor(() => expect(counter()).toBe(m.noMatches()))

		await act(async () => rerender(view('הגיע עכשיו')))

		await waitFor(() => expect(counter()).toBe('1/1'))
		expect(onReveal).not.toHaveBeenCalled()
	})

	it('searches a virtualized list by its data, and asks it to scroll to the match', async () => {
		const scrollToRow = vi.fn()
		const source: FindSource = { lines: ['אין', 'יש יעד', 'אין', 'עוד יעד'], scrollToRow }
		function Virtualized() {
			useFindSource(source)
			// Only the first line is on the page.
			return <span data-find-row={0}>{source.lines[0]}</span>
		}
		render(
			<FindScope>
				<Virtualized />
			</FindScope>,
		)

		openFind()
		type('יעד')
		await waitFor(() => expect(counter()).toBe('1/2'))
		expect(scrollToRow).toHaveBeenLastCalledWith(1)
		fireEvent.click(screen.getByRole('button', { name: m.findNext() }))
		expect(scrollToRow).toHaveBeenLastCalledWith(3)
	})
})
