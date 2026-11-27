// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import { AttachmentRow } from './attachment-row'

const mocks = vi.hoisted(() => ({
	open: vi.fn(),
	listAttached: vi.fn(),
	attachToProject: vi.fn(),
	detachFromProject: vi.fn(),
	listPending: vi.fn(),
	stagePending: vi.fn(),
	removePending: vi.fn(),
	listeners: new Set<() => void>(),
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open }))
vi.mock('~/lib/attachment-store', () => ({
	...mocks,
	AttachmentRejected: class extends Error {
		constructor(
			readonly reason: string,
			readonly fileName: string,
		) {
			super(reason)
		}
	},
	onAttachmentsChanged: (listener: () => void) => {
		mocks.listeners.add(listener)
		return () => mocks.listeners.delete(listener)
	},
}))

const item = (name: string) => ({ id: name, name, file: `attachments/${name}`, mime: 'text/plain', source: 'device' })

beforeEach(() => {
	mocks.listAttached.mockResolvedValue([item('שקפים.pptx')])
	mocks.listPending.mockResolvedValue([])
})
afterEach(() => {
	cleanup()
	vi.clearAllMocks()
})

describe('AttachmentRow', () => {
	it('shows a project’s files, each name isolated, and removes one', async () => {
		mocks.detachFromProject.mockImplementation(async () => {
			mocks.listAttached.mockResolvedValue([])
			mocks.listeners.forEach((listener) => listener())
		})
		render(<AttachmentRow recordPath="/p/transcript.vibe.json" platform="claude" />)

		const name = await screen.findByText('שקפים.pptx')
		expect(name.tagName).toBe('BDI')
		fireEvent.click(screen.getByRole('button', { name: m.removeAttachment({ name: 'שקפים.pptx' }) }))

		await waitFor(() => expect(screen.queryByText('שקפים.pptx')).toBeNull())
		expect(mocks.detachFromProject).toHaveBeenCalledWith('/p/transcript.vibe.json', 'שקפים.pptx')
	})

	it('holds files for the recording that is running when there is no project yet', async () => {
		mocks.open.mockResolvedValue(['/downloads/a.pdf'])
		render(<AttachmentRow platform="claude" />)

		fireEvent.click(await screen.findByRole('button', { name: m.attachFiles() }))

		await waitFor(() => expect(mocks.stagePending).toHaveBeenCalledWith('/downloads/a.pdf'))
		expect(mocks.attachToProject).not.toHaveBeenCalled()
	})

	it('says beside the chips why a file was not added, and goes on with the others', async () => {
		mocks.open.mockResolvedValue(['/d/a.pdf', '/d/b.txt'])
		render(<AttachmentRow recordPath="/p/transcript.vibe.json" platform="ollama" />)

		fireEvent.click(await screen.findByRole('button', { name: m.attachFiles() }))

		expect((await screen.findByRole('alert')).textContent).toBe(m.attachmentPdfUnsupported())
		expect(mocks.attachToProject).toHaveBeenCalledTimes(1)
		expect(mocks.attachToProject).toHaveBeenCalledWith('/p/transcript.vibe.json', '/d/b.txt')
	})
})
