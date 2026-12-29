// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai'
import type { Job, TranscribeQueue } from './use-transcribe-queue'
import { shouldAutoSummarize, shouldAutoTitle, summaryKey, transcriptRoom, useSummaries } from './use-summaries'

const mocks = vi.hoisted(() => ({ stream: vi.fn(), ask: vi.fn() }))
vi.mock('sonner', () => ({ toast: { warning: vi.fn(), error: vi.fn() } }))
vi.mock('~/lib/attachment-store', () => ({ listAttached: async () => [], readStored: async () => ({ files: [], unreadable: [] }) }))
vi.mock('~/providers/preference', async () => {
	const { DEFAULT_AI } = await import('~/lib/ai')
	const ai = { ...DEFAULT_AI, tasks: { ...DEFAULT_AI.tasks, summary: { ...DEFAULT_AI.tasks.summary, enabled: true } } }
	return { usePreferenceProvider: () => ({ ai }) }
})
vi.mock('~/lib/ai', async (original) => ({
	...(await original<typeof import('~/lib/ai')>()),
	createClient: () => ({ stream: mocks.stream, ask: mocks.ask }),
}))

const segments = [{ start: 0, stop: 1, text: 'New transcript' }]

function completed(overrides: Partial<Pick<Job, 'status' | 'hydrated' | 'summary' | 'segments'>> = {}) {
	return { status: 'done', hydrated: false, summary: undefined, segments, ...overrides } as Pick<Job, 'status' | 'hydrated' | 'summary' | 'segments'>
}

describe('room for the transcript beside the prompt', () => {
	const text = { name: 'a.txt', kind: 'text' as const, mime: 'text/plain', data: 'x'.repeat(6000) }

	it('lets a long prompt without attachments be, as before: the transcript is chunked around it', () => {
		expect(() => transcriptRoom('p'.repeat(6000), [], 4096)).not.toThrow()
	})

	it('refuses attached text that would crowd the transcript out', () => {
		expect(() => transcriptRoom(`prompt\n${text.data}`, [text], 4096)).toThrow()
		expect(transcriptRoom(`prompt\n${text.data}`, [text], 65_536)).toBeGreaterThan(0)
	})
})

describe('automatic summaries', () => {
	it('is opt-in by default', () => {
		expect(DEFAULT_AI.tasks.summary.autoOnFinish).toBe(false)
	})

	it('runs only when a session job transitions to done', () => {
		expect(shouldAutoSummarize(completed(), 'running')).toBe(true)
		expect(shouldAutoSummarize(completed(), undefined)).toBe(false)
		expect(shouldAutoSummarize(completed(), 'done')).toBe(false)
	})

	it('never auto-runs for hydrated, empty, or already summarized jobs', () => {
		expect(shouldAutoSummarize(completed({ hydrated: true }), 'running')).toBe(false)
		expect(shouldAutoSummarize(completed({ segments: [] }), 'running')).toBe(false)
		expect(shouldAutoSummarize(completed({ summary: 'Existing' }), 'running')).toBe(false)
	})
})

describe('automatic titles', () => {
	const recording = (overrides: Partial<Job> = {}) =>
		({ status: 'done', hydrated: false, source: 'record', name: 'Record-2026-11-12 08-00-00', segments, ...overrides }) as Job

	it('titles a recording that arrives with its live transcript, and every finished (re-)transcription', () => {
		expect(shouldAutoTitle(recording({ hydrated: true }), undefined)).toBe(true)
		expect(shouldAutoTitle(recording({ hydrated: true }), 'running')).toBe(true)
		// Re-transcribed from Recents: a new job of source 'file' that keeps the recording's name.
		expect(shouldAutoTitle(recording({ source: 'file' }), 'running')).toBe(true)
		// An imported file keeps its app-given File- name until the AI names it.
		expect(shouldAutoTitle(recording({ source: 'file', name: 'File-ראיון עם סבא' }), 'running')).toBe(true)
	})

	it('leaves named, empty, unfinished and merely opened projects alone', () => {
		expect(shouldAutoTitle(recording({ name: 'Weekly sync' }), 'running')).toBe(false)
		expect(shouldAutoTitle(recording({ segments: [] }), 'running')).toBe(false)
		expect(shouldAutoTitle(recording({ status: 'running' }), 'queued')).toBe(false)
		expect(shouldAutoTitle(recording(), 'done')).toBe(false)
		expect(shouldAutoTitle(recording({ hydrated: true, source: undefined }), undefined)).toBe(false)
	})
})

describe('a summary in one pass', () => {
	it('keys by the project file, else the job', () => {
		expect(summaryKey({ id: '7', savedPath: '/a.json' })).toBe('/a.json')
		expect(summaryKey({ id: '7' })).toBe('7')
	})

	it('streams without the score line and saves by its path after the job left the queue', async () => {
		const queue = { jobs: [] as Job[], setJobSummary: vi.fn(), setJobThread: vi.fn(), renameJob: vi.fn() } as unknown as TranscribeQueue
		const { result } = renderHook(() => useSummaries(queue))
		const drafts: string[] = []
		let system = ''
		mocks.stream.mockImplementation(async (_prompt: string, onToken: (token: string) => void, _files: unknown, rules: string) => {
			system = rules
			for (const token of ['<!-- vis', 'uals: flow 2 -->\n', '## א\n\n', '```dibe:flow\nא -> ב\nב -> ג\n', '```\n\nסוף']) {
				await act(async () => onToken(token))
				drafts.push(result.current.drafts['/a.json'])
			}
		})
		const job = { id: '1', name: 'Weekly', status: 'done', segments, savedPath: '/a.json' } as unknown as Job

		await result.current.summarize(job)

		expect(system).toContain('<!-- visuals: table N')
		expect(drafts.some((draft) => draft.includes('##'))).toBe(true)
		for (const draft of drafts) expect(draft).not.toMatch(/<!--|dibe:flow/)
		expect(queue.setJobSummary).toHaveBeenCalledWith('1', '## א\n\nסוף', '/a.json')
		expect(mocks.ask).not.toHaveBeenCalled()
	})
})

describe('a summary of a project that is still being saved', () => {
	it('runs under the saved path, so the screen finds it and a closed project keeps it', async () => {
		const queue = { jobs: [] as Job[], whenSaved: async () => '/fresh.json', setJobSummary: vi.fn(), renameJob: vi.fn() } as unknown as TranscribeQueue
		const { result } = renderHook(() => useSummaries(queue))
		let pending: Record<string, boolean> = {}
		mocks.stream.mockImplementation(async (_prompt: string, onToken: (token: string) => void) => {
			await act(async () => onToken('Text'))
			pending = result.current.pending
		})

		await result.current.summarize({ id: '9', name: 'Weekly', status: 'done', segments } as unknown as Job)

		expect(pending).toEqual({ '/fresh.json': true })
		expect(queue.setJobSummary).toHaveBeenCalledWith('9', 'Text', '/fresh.json')
	})
})

describe('adding a chart', () => {
	const chart = '```dibe:flow\nא -> ב\nב -> ג\n```'
	const job = (text = 'New transcript') =>
		({ id: '1', name: 'Weekly', status: 'done', segments: [{ start: 0, stop: 1, text }], summary: 'Old summary', savedPath: '/a.json' }) as unknown as Job

	/** What the queue would store, given the summary the project has when the chart arrives. */
	function applied(queue: TranscribeQueue, current: string) {
		const change = vi.mocked(queue.setJobSummary).mock.calls[0][1]
		return typeof change === 'function' ? change(current) : change
	}

	it('goes into the summary as it is when the model answers', async () => {
		const queue = { jobs: [] as Job[], setJobSummary: vi.fn() } as unknown as TranscribeQueue
		const { result } = renderHook(() => useSummaries(queue))
		mocks.ask.mockReset().mockResolvedValue(chart)

		expect(await result.current.addVisual(job(), 'flow', '')).toBe('added')

		const next = applied(queue, 'Newer summary')
		expect(next).toContain('Newer summary')
		expect(next).toContain('dibe:flow')
		expect(next).not.toContain('Old summary')
	})

	it('looks through all of a long recording until a part has the data', async () => {
		const queue = { jobs: [] as Job[], setJobSummary: vi.fn() } as unknown as TranscribeQueue
		const { result } = renderHook(() => useSummaries(queue))
		mocks.ask.mockReset().mockResolvedValueOnce('nothing here').mockResolvedValueOnce(chart)
		const long = Array.from({ length: 40_000 }, (_, line) => `line ${line} of a long lecture`).join('\n')

		expect(await result.current.addVisual(job(long), 'flow', '')).toBe('added')
		expect(mocks.ask).toHaveBeenCalledTimes(2)
	})
})
