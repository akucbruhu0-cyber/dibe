// @vitest-environment jsdom

import { render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import HandoffTranscriptSaver from './handoff-transcript-saver'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => undefined),
	saveTranscript: vi.fn(),
	readTranscript: vi.fn(),
	updateTranscription: vi.fn(),
	announce: (_payload: unknown) => {},
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({
	listen: async (_event: string, handler: (event: { payload: unknown }) => void) => {
		mocks.announce = (payload) => handler({ payload })
		return () => {}
	},
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }))
vi.mock('~/lib/transcripts-store', () => ({
	notifyTranscriptsChanged: vi.fn(),
	saveTranscript: mocks.saveTranscript,
	readTranscript: mocks.readTranscript,
	updateTranscription: mocks.updateTranscription,
	transcriptsFolder: async () => '/projects',
}))
// The switch is off: it is about files the user picked, never about a recording.
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => ({ saveTranscripts: false, projectsPath: null }) }))

const done = {
	state: 'done',
	savedPath: '/data/recovered/phone.m4a',
	name: 'phone',
	processedPath: '/t/processed.wav',
	segments: [{ start: 0, stop: 1, text: 'שלום' }],
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.invoke.mockResolvedValue(undefined)
	mocks.saveTranscript.mockResolvedValue({ recordPath: '/p/transcript.vibe.json', mediaPath: '/p/audio.m4a' })
	render(<HandoffTranscriptSaver />)
})

it('keeps every phone recording, and lets the backend drop its copy once it is saved', async () => {
	mocks.announce(done)
	await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('forget_recovered', { path: done.savedPath }))
	expect(mocks.saveTranscript).toHaveBeenCalledWith(
		expect.objectContaining({ sourcePath: done.savedPath, segments: done.segments, processedPath: done.processedPath }),
	)
})

it('leaves that copy alone when saving failed', async () => {
	mocks.saveTranscript.mockResolvedValue(null)
	mocks.announce(done)
	await new Promise((resolve) => setTimeout(resolve, 0))
	expect(mocks.saveTranscript).toHaveBeenCalled()
	expect(mocks.invoke).not.toHaveBeenCalledWith('forget_recovered', expect.anything())
})

it('keeps the audio of a recording in which nothing was heard', async () => {
	mocks.announce({ ...done, segments: [] })
	await waitFor(() => expect(mocks.saveTranscript).toHaveBeenCalledWith(expect.objectContaining({ sourcePath: done.savedPath, segments: [] })))
})

/** DIBE was reopened after a failed transcription and made a project of the audio; then the phone sent it again. */
describe('a recording that has a project already', () => {
	const record = '/projects/Record-phone/transcript.vibe.json'
	const forgotten = () => waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('forget_recovered', { path: done.savedPath }))

	beforeEach(() => mocks.invoke.mockImplementation(async (command) => (command === 'project_of_recording' ? record : undefined)))

	it('gets its transcript there, and no second project', async () => {
		mocks.readTranscript.mockResolvedValue({ name: 'Record-phone', segments: [] })
		mocks.updateTranscription.mockResolvedValue({})
		mocks.announce(done)
		await forgotten()
		expect(mocks.invoke).toHaveBeenCalledWith('project_of_recording', { path: done.savedPath, projects: '/projects' })
		expect(mocks.updateTranscription).toHaveBeenCalledWith(record, done.segments, done.processedPath)
		expect(mocks.saveTranscript).not.toHaveBeenCalled()
	})

	it('keeps the transcript it has, which the user may have corrected', async () => {
		mocks.readTranscript.mockResolvedValue({ name: 'Record-phone', segments: [{ start: 0, stop: 1, text: 'מתוקן' }] })
		mocks.announce(done)
		await forgotten()
		expect(mocks.updateTranscription).not.toHaveBeenCalled()
		expect(mocks.saveTranscript).not.toHaveBeenCalled()
	})
})
