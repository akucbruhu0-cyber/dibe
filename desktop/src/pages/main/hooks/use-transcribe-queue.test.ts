// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Segment } from '~/lib/transcript'
import { reconcileProjectName, useTranscribeQueue } from './use-transcribe-queue'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	updateTranscription: vi.fn(async (): Promise<{ processedFile?: string } | null> => ({})),
	preference: {
		modelPath: '/models/m.bin',
		gpuDevice: null,
		noGpu: false,
		unloadTimeoutMinutes: 5,
		modelOptions: { lang: 'he' },
		ffmpegOptions: { normalize_loudness: false, custom_command: null as string | null },
		autoExport: { enabled: false },
		saveTranscripts: true,
	},
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }))
vi.mock('sonner', () => ({ toast: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn(), dismiss: vi.fn() } }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => mocks.preference }))
vi.mock('~/lib/gpu-memory', () => ({ gpuOutOfMemoryBefore: () => false, rememberGpuOutOfMemory: vi.fn() }))
vi.mock('~/lib/keep-awake', () => ({ KEEP_AWAKE: {}, startKeepAwake: vi.fn(), stopKeepAwake: vi.fn() }))
vi.mock('./use-live-transcript', () => ({ waitForLiveIdle: async () => {} }))
vi.mock('~/lib/transcripts-store', async (original) => ({
	...(await original<typeof import('~/lib/transcripts-store')>()),
	notifyTranscriptsChanged: vi.fn(),
	renameTranscript: vi.fn(),
	saveTranscript: vi.fn(async () => null),
	updateTranscription: mocks.updateTranscription,
	updateTranscriptSpeakerNames: vi.fn(),
	updateTranscriptSummary: vi.fn(),
	updateTranscriptThread: vi.fn(),
}))

describe('project name reconciliation', () => {
	it('keeps reconciling when the live title changes during a slow rename', async () => {
		let liveName = 'Second draft'
		const rename = vi.fn(async (_path: string, name: string) => {
			if (name === 'Second draft') liveName = 'Final title'
			return {
				path: `/projects/${name}/transcript.vibe.json`,
				mediaPath: `/projects/${name}/audio.wav`,
				name,
				createdAt: new Date(0),
			}
		})

		const result = await reconcileProjectName(
			'Original',
			{ recordPath: '/projects/Original/transcript.vibe.json', mediaPath: '/projects/Original/audio.wav' },
			() => liveName,
			rename,
		)

		expect(rename.mock.calls.map(([, name]) => name)).toEqual(['Second draft', 'Final title'])
		expect(result).toEqual({
			recordPath: '/projects/Final title/transcript.vibe.json',
			mediaPath: '/projects/Final title/audio.wav',
		})
	})
})

describe('transcribing a project again over its transcript', () => {
	const live: Segment[] = [{ start: 0, stop: 150, text: 'שלום מהתמלול החי' }]
	const record = { version: 1, name: 'Record-x', sourcePath: '/p/audio.wav', createdAt: '2026-10-27T08:00:00.000Z', segments: live }

	/** A project with a live transcript, transcribed again; resolves `finish` to end the run. */
	async function rerun() {
		let finish: (segments: Segment[]) => void = () => {}
		mocks.invoke.mockImplementation((command: string) =>
			command === 'transcribe' ? new Promise((resolve) => (finish = (segments) => resolve({ segments }))) : Promise.resolve('loaded'),
		)
		const { result } = renderHook(() => useTranscribeQueue())
		let jobId: string | null = null
		act(() => {
			jobId = result.current.hydrate(record, '/p/transcript.vibe.json', '/p/audio.wav', 'record')
		})
		act(() => result.current.transcribeJob(jobId!, true))
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('transcribe', expect.anything()))
		return { result, finish: (segments: Segment[]) => act(async () => finish(segments)) }
	}

	it('replaces the transcript once the new one finishes', async () => {
		const { result, finish } = await rerun()
		const fresh = [{ start: 0, stop: 150, text: 'שלום מהקובץ' }]

		await finish(fresh)

		await waitFor(() => expect(result.current.jobs[0]).toMatchObject({ status: 'done', segments: fresh }))
		expect(mocks.updateTranscription).toHaveBeenLastCalledWith('/p/transcript.vibe.json', fresh, undefined)
	})

	it('keeps the transcript when the run is cancelled', async () => {
		mocks.updateTranscription.mockClear()
		const { result, finish } = await rerun()

		// A cancel resolves with what was heard so far: here nothing, which must not overwrite it.
		act(() => result.current.cancelCurrent())
		await finish([])

		await waitFor(() => expect(result.current.jobs[0]).toMatchObject({ status: 'done', segments: live }))
		expect(mocks.updateTranscription).not.toHaveBeenCalled()
	})
})

describe('loudness normalization', () => {
	it.each([true, false])('asks the server for what the switch says: %s', async (on) => {
		mocks.invoke.mockReset()
		mocks.invoke.mockImplementation(async (command: string) => (command === 'transcribe' ? { segments: [] } : 'loaded'))
		mocks.preference.ffmpegOptions.normalize_loudness = on
		const { result } = renderHook(() => useTranscribeQueue())

		act(() => result.current.enqueue([{ name: 'quiet', path: '/p/quiet.wav' }]))

		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('transcribe', { options: expect.objectContaining({ normalize_loudness: on }) }))
		mocks.preference.ffmpegOptions.normalize_loudness = false
	})
})

describe('the custom audio command', () => {
	it('goes with the transcription', async () => {
		mocks.invoke.mockReset()
		mocks.invoke.mockImplementation(async (command: string) => (command === 'transcribe' ? { segments: [] } : 'loaded'))
		mocks.preference.ffmpegOptions.custom_command = '-af highpass=f=100'
		const { result } = renderHook(() => useTranscribeQueue())

		act(() => result.current.enqueue([{ name: 'hum', path: '/p/hum.wav' }]))

		await waitFor(() =>
			expect(mocks.invoke).toHaveBeenCalledWith('transcribe', { options: expect.objectContaining({ ffmpeg_command: '-af highpass=f=100' }) }),
		)
		mocks.preference.ffmpegOptions.custom_command = null
	})
})

describe('the processed copy of the audio', () => {
	const lines = [{ start: 0, stop: 1, text: 'x' }]
	const heard = (path: string) => expect.objectContaining({ options: expect.objectContaining({ path, keep_processed: true }) })

	it('is what an imported file plays once it is saved', async () => {
		const store = await import('~/lib/transcripts-store')
		vi.mocked(store.saveTranscript).mockClear()
		vi.mocked(store.saveTranscript).mockResolvedValueOnce({
			recordPath: '/a/transcript.vibe.json',
			mediaPath: '/a/audio.wav',
			processedFile: 'processed-1.wav',
		})
		mocks.invoke.mockImplementation(async (command: string) =>
			command === 'transcribe' ? { segments: lines, processed_path: '/t/processed.wav' } : 'loaded',
		)
		const { result } = renderHook(() => useTranscribeQueue())

		act(() => result.current.enqueue([{ name: 'talk', path: '/p/talk.wav' }]))

		await waitFor(() => expect(result.current.jobs[0]).toMatchObject({ path: '/a/audio.wav', processedFile: 'processed-1.wav' }))
		expect(store.saveTranscript).toHaveBeenCalledWith(expect.objectContaining({ sourcePath: '/p/talk.wav', processedPath: '/t/processed.wav' }))
	})

	it('is replaced by a new transcription, which starts from the recording as it was made', async () => {
		const record = {
			version: 1,
			name: 'Record-x',
			sourcePath: '/p/audio.wav',
			createdAt: '2026-10-27T08:00:00.000Z',
			segments: lines,
			processedAudioFile: 'processed-1.wav',
		}
		mocks.invoke.mockReset()
		mocks.invoke.mockImplementation(async (command: string) =>
			command === 'transcribe' ? { segments: lines, processed_path: '/t/processed.wav' } : 'loaded',
		)
		mocks.updateTranscription.mockResolvedValueOnce({ processedFile: 'processed-2.wav' })
		const { result } = renderHook(() => useTranscribeQueue())
		act(() => void result.current.hydrate(record, '/p/transcript.vibe.json', '/p/audio.wav'))
		expect(result.current.jobs[0].processedFile).toBe('processed-1.wav')

		act(() => result.current.transcribeJob(result.current.jobs[0].id, true))

		await waitFor(() => expect(result.current.jobs[0].processedFile).toBe('processed-2.wav'))
		expect(mocks.invoke).toHaveBeenCalledWith('transcribe', heard('/p/audio.wav'))
		expect(mocks.updateTranscription).toHaveBeenLastCalledWith('/p/transcript.vibe.json', lines, '/t/processed.wav')
	})

	it('is not asked for when the transcript will not be saved', async () => {
		mocks.invoke.mockReset()
		mocks.invoke.mockImplementation(async (command: string) => (command === 'transcribe' ? { segments: lines } : 'loaded'))
		mocks.preference.saveTranscripts = false
		const { result } = renderHook(() => useTranscribeQueue())

		act(() => result.current.enqueue([{ name: 'talk', path: '/p/talk.wav' }]))

		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('transcribe', { options: expect.objectContaining({ keep_processed: false }) }))
		mocks.preference.saveTranscripts = true
	})
})

describe('loading the model while a live session holds it', () => {
	it('transcribes anyway, without an error or a GPU fallback', async () => {
		const fresh = [{ start: 0, stop: 150, text: 'שלום' }]
		const toast = (await import('sonner')).toast
		mocks.invoke.mockImplementation(async (command: string) => {
			if (command === 'load_model') throw { code: 'live_busy', message: 'a live session holds the model' }
			if (command === 'transcribe') return { segments: fresh }
		})
		const { result } = renderHook(() => useTranscribeQueue())

		act(() => result.current.enqueue([{ name: 'talk.wav', path: '/r/talk.wav' }]))

		await waitFor(() => expect(result.current.jobs[0]).toMatchObject({ status: 'done', segments: fresh }))
		expect(toast.warning).not.toHaveBeenCalled()
	})
})

describe('a summary that finishes after its project was left', () => {
	const record = (name: string) => ({ version: 1, name, sourcePath: `/${name}/audio.wav`, createdAt: '2026-12-09T08:00:00.000Z', segments: [] })

	it('lands in its own project file, and in the project once it is open again', async () => {
		const { updateTranscriptSummary } = await import('~/lib/transcripts-store')
		const { result } = renderHook(() => useTranscribeQueue())
		let first: string | null = null
		act(() => {
			first = result.current.hydrate(record('a'), '/a.json')
		})
		// Opening another Recent replaces the session: the job the summary started on is gone.
		act(() => void result.current.hydrate(record('b'), '/b.json'))
		act(() => result.current.setJobSummary(first!, 'S', '/a.json'))
		expect(updateTranscriptSummary).toHaveBeenLastCalledWith('/a.json', 'S')
		expect(result.current.jobs[0].summary).toBeUndefined()

		act(() => void result.current.hydrate(record('a'), '/a.json'))
		act(() => result.current.setJobSummary(first!, 'S2', '/a.json'))
		expect(result.current.jobs[0]).toMatchObject({ savedPath: '/a.json', summary: 'S2' })
	})

	it('follows a rename made while it ran (the AI title moves the folder)', async () => {
		const store = await import('~/lib/transcripts-store')
		vi.mocked(store.renameTranscript).mockResolvedValueOnce({ path: '/titled.json' } as Awaited<ReturnType<typeof store.renameTranscript>>)
		const { result } = renderHook(() => useTranscribeQueue())
		let id: string | null = null
		act(() => {
			id = result.current.hydrate(record('Record-1'), '/record-1.json')
		})
		await act(async () => void (await result.current.renameJob(id!, 'Titled')))
		act(() => result.current.setJobSummary(id!, 'S', '/record-1.json'))
		expect(store.updateTranscriptSummary).toHaveBeenLastCalledWith('/titled.json', 'S')
	})

	it('waits for the project to be saved, and reaches it though another one was opened meanwhile', async () => {
		const store = await import('~/lib/transcripts-store')
		vi.mocked(store.updateTranscriptSummary).mockClear()
		mocks.invoke.mockImplementation(async (command: string) => (command === 'transcribe' ? { segments: [{ start: 0, stop: 1, text: 'x' }] } : 'loaded'))
		let saved: (result: { recordPath: string; mediaPath: string }) => void = () => {}
		vi.mocked(store.saveTranscript).mockImplementationOnce(() => new Promise((resolve) => (saved = resolve)))
		const { result } = renderHook(() => useTranscribeQueue())
		act(() => result.current.enqueue([{ name: 'big', path: '/p/big.mp4' }]))
		await waitFor(() => expect(result.current.running).toBe(false))
		const { id } = result.current.jobs[0]
		const whenSaved = result.current.whenSaved(id)

		act(() => void result.current.hydrate(record('b'), '/b.json'))
		act(() => result.current.setJobSummary(id, 'S'))
		expect(store.updateTranscriptSummary).not.toHaveBeenCalled()
		await act(async () => saved({ recordPath: '/big.json', mediaPath: '/big.mp4' }))

		expect(store.updateTranscriptSummary).toHaveBeenCalledWith('/big.json', 'S')
		expect(result.current.jobs[0].summary).toBeUndefined()
		expect(await whenSaved).toBe('/big.json')
	})

	it('changes the summary the project has now', async () => {
		const store = await import('~/lib/transcripts-store')
		const { result } = renderHook(() => useTranscribeQueue())
		let id: string | null = null
		act(() => {
			id = result.current.hydrate({ ...record('a'), summary: 'Old' }, '/a.json')
		})
		act(() => result.current.setJobSummary(id!, 'New'))
		act(() => result.current.setJobSummary(id!, (current) => `${current} + chart`))

		expect(result.current.jobs[0].summary).toBe('New + chart')
		expect(store.updateTranscriptSummary).toHaveBeenLastCalledWith('/a.json', 'New + chart')
	})
})

describe('a project deleted while it is open', () => {
	const project = (name: string) => ({ version: 1, name, sourcePath: `/${name}/audio.wav`, createdAt: '2026-12-09T08:00:00.000Z', segments: [] })
	const deleted = (path: string) => act(() => void window.dispatchEvent(new CustomEvent('vibe:transcript-deleted', { detail: path })))

	it('leaves the screen', () => {
		const { result } = renderHook(() => useTranscribeQueue())
		act(() => void result.current.hydrate(project('a'), '/a.json'))

		deleted('/other.json')
		expect(result.current.selectedJob?.name).toBe('a')
		deleted('/a.json')

		expect(result.current).toMatchObject({ jobs: [], selectedId: null })
	})

	it('leaves the file that is being transcribed alone, and shows that instead', async () => {
		mocks.invoke.mockImplementation((command: string) => (command === 'transcribe' ? new Promise(() => {}) : Promise.resolve('loaded')))
		const { result } = renderHook(() => useTranscribeQueue())
		act(() => result.current.enqueue([{ name: 'big', path: '/p/big.mp4' }]))
		await waitFor(() => expect(result.current.activeId).not.toBeNull())
		act(() => void result.current.hydrate(project('a'), '/a.json', null, 'record'))
		expect(result.current.selectedJob?.name).toBe('a')

		deleted('/a.json')

		expect(result.current.selectedJob?.path).toBe('/p/big.mp4')
		expect(result.current).toMatchObject({ running: true, isAborting: false })
	})
})
