import { invoke } from '@tauri-apps/api/core'
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event'
import * as webview from '@tauri-apps/api/webviewWindow'
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import successSound from '~/assets/success.mp3'
import { m } from '~/paraglide/messages.js'
import { audioOptions } from '~/lib/audio-processing'
import * as config from '~/lib/config'
import { KEEP_AWAKE, startKeepAwake, stopKeepAwake } from '~/lib/keep-awake'
import { validPath } from '~/lib/media'
import { sharedFolder, summarizeResults, type AutoExportResult } from '~/lib/auto-export'
import { notify } from '~/lib/notify'
import { autoProjectName } from '~/lib/project-name'
import { gpuOutOfMemoryBefore, rememberGpuOutOfMemory } from '~/lib/gpu-memory'
import { fatalRunError, isGpuOutOfMemory, isUserError, loadedUnlessBusy, serverErrorCodes } from '~/lib/server-errors'
import type { Segment, SpeakerNames, Transcript } from '~/lib/transcript'
import type { Meeting } from '~/lib/calendar'
import {
	notifyTranscriptsChanged,
	renameTranscript,
	saveTranscript,
	TRANSCRIPT_DELETED_EVENT,
	updateTranscription,
	type AiThreadEntry,
	type Change,
	type TranscriptRecord,
	type SaveTranscriptResult,
	type TranscriptEntry,
} from '~/lib/transcripts-store'
import type { NamedPath, ProjectSource } from '~/lib/types'
import { ErrorModalContext } from '~/providers/error-modal'
import { withoutUnsupportedOptions } from '~/lib/model'
import { type Preference, usePreferenceProvider } from '~/providers/preference'
import { useAutoExport } from './use-auto-export'
import { useJobEdits } from './use-job-edits'
import { waitForLiveIdle } from './use-live-transcript'

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled'

/** One transcription input. `projectName` re-runs an existing project under the title it already has. */
export interface EnqueueItem extends NamedPath {
	/** Title of the project this input came from; used verbatim, without a source prefix. */
	projectName?: string
}

export interface Job {
	id: string
	name: string
	path: string
	/** The project's processed copy of `path`; it is played, and `path` is what is transcribed again. */
	processedFile?: string
	/** Origin of this newly created project. */
	source?: ProjectSource
	status: JobStatus
	/** 0..100, only meaningful while running */
	progress: number
	segments: Segment[]
	error?: string
	/** wall clock seconds the transcription took */
	seconds?: number
	/** path of the .vibe.json this job was saved to / loaded from, when persisted */
	savedPath?: string
	/** true when the job was loaded from the store rather than transcribed in this session */
	hydrated?: boolean
	/** Last AI summary of this transcript, when one was made. */
	summary?: string
	/** Questions asked about this transcript and their answers, oldest first. */
	thread?: AiThreadEntry[]
	/** Names the user gave the diarized speakers, by zero-based speaker index. */
	speakerNames?: SpeakerNames
	/** What auto-export did with this transcript, when it ran. */
	exported?: AutoExportResult
	meeting?: Meeting
}

/** A run of two or more files: what batch users watch instead of the transcripts. */
export interface BatchProgress {
	total: number
	done: number
	startedAt: number
	/** Seconds per finished file so far, for the time estimate; null until one finished. */
	secondsPerFile: number | null
}

export interface BatchSummary {
	total: number
	seconds: number
	exported: number
	skipped: number
	fallback: number
	failed: number
	/** The one folder everything went to, when there is one. */
	folder: string | null
	/** Jobs whose export did not go as planned, for "Show details". */
	exceptions: { name: string; detail: string }[]
}

export interface TranscribeQueue {
	jobs: Job[]
	activeId: string | null
	selectedId: string | null
	selectedJob: Job | null
	running: boolean
	isAborting: boolean
	hasResults: boolean
	selectJob: (id: string) => void
	enqueue: (files: EnqueueItem[]) => void
	/** Transcribe the media of a hydrated project with no transcript, or `again` over the one it keeps unless this one finishes. */
	transcribeJob: (jobId: string, again?: boolean) => void
	/**
	 * Replace the session with a transcript loaded from the store, shown as a finished job.
	 * `audioPath` is the media copy kept in the project folder, when it still has one; it becomes the
	 * job's path so the player keeps working after the original file moved away.
	 */
	hydrate: (record: TranscriptRecord, savedPath: string, audioPath?: string | null, source?: ProjectSource) => string | null
	/** Inline edit of one segment's text. Persists to the job's saved file when it has one. */
	updateSegmentText: (jobId: string, segmentIndex: number, text: string) => void
	/** Replace all of a job's segments, for edits that join or remove lines. Persists like the inline edit. */
	setSegments: (jobId: string, segments: Segment[]) => void
	/**
	 * Rename the visible project and its persisted record, when one exists. With `ifName`, renames only
	 * while the job still has that name (an AI title never overrides the user's).
	 */
	renameJob: (jobId: string, name: string, ifName?: string) => Promise<boolean>
	/** Update the visible title while the inline rename editor is open. */
	previewJobName: (jobId: string, name: string) => void
	/** Where the job's project is saved, waiting for a save that is still going; undefined when it is not saved. */
	whenSaved: (jobId: string) => Promise<string | undefined>
	/**
	 * Attach an AI summary to the job with this id or `savedPath`, and persist it, even once the job left
	 * the queue: opening another project replaces it mid-summary. A function gets the summary there is by
	 * then, for a change that was asked for minutes ago.
	 */
	setJobSummary: (jobId: string, summary: Change<string>, savedPath?: string) => void
	/** Replace or change the question-and-answer thread of a job. Finds and persists like the summary. */
	setJobThread: (jobId: string, thread: Change<AiThreadEntry[]>, savedPath?: string) => void
	/** Name one diarized speaker; an empty name restores "Speaker N". Persists like the segment edits. */
	setSpeakerName: (jobId: string, speaker: number, name: string) => void
	/** Attribute one line to a speaker: a line diarization missed, or one it got wrong. */
	setSegmentSpeaker: (jobId: string, segmentIndex: number, speaker: number) => void
	cancelCurrent: () => void
	cancelAll: () => void
	reset: () => void
	/** Progress across a run of several files, null for a single file or when idle. */
	batch: BatchProgress | null
	/** The finished card's content, until dismissed. */
	batchSummary: BatchSummary | null
	dismissBatchSummary: () => void
	/** Finished jobs auto-export has not written yet: the count behind "Export all". */
	unexportedCount: number
	/** Export every finished job that has nothing written yet, with the current settings. */
	exportFinished: () => Promise<void>
}

let jobCounter = 0
function nextJobId() {
	jobCounter += 1
	return `job-${jobCounter}`
}

/** Options shared by every file of a run (diarize / vad model paths). */
async function buildSharedOptions(preference: Preference) {
	const requiresVad = preference.modelMetadata?.capabilities.requires_vad ?? false
	const needsFolder = preference.diarizeEnabled || preference.stableTimestampsEnabled || requiresVad
	const modelsFolder = needsFolder ? await invoke<string>('get_models_folder') : null
	return {
		...audioOptions(preference.ffmpegOptions),
		...(preference.diarizeEnabled ? { diarize_model: `${modelsFolder}/${config.diarizeModelFilename}` } : {}),
		...(preference.stableTimestampsEnabled || requiresVad ? { vad_model: `${modelsFolder}/${config.vadModelFilename}` } : {}),
		...(preference.stableTimestampsEnabled ? { stable_timestamps: true } : {}),
	}
}

/** Reload the current model on the CPU. False when even that failed, so the original error stands. */
async function reloadOnCpu(preference: Preference): Promise<boolean> {
	try {
		await invoke('load_model', {
			modelPath: preference.modelPath,
			gpuDevice: preference.gpuDevice,
			noGpu: true,
			unloadTimeoutMinutes: preference.unloadTimeoutMinutes,
		})
		return true
	} catch (error) {
		console.error('reloading on the CPU after the GPU ran out of memory failed', error)
		return false
	}
}

function errorParts(error: unknown) {
	const object = typeof error === 'object' && error !== null ? (error as { code?: string; message?: string }) : null
	const message = object?.message || String(error)
	return { code: object?.code, message: object?.code === serverErrorCodes.CUSTOM_COMMAND_FAILED ? m.customCommandFailed({ detail: message }) : message }
}

/** Re-read the live title after every rename so slow disk I/O can never restore a stale draft. */
export async function reconcileProjectName(
	initialName: string,
	saved: SaveTranscriptResult,
	latestName: () => string | undefined,
	rename: (path: string, name: string) => Promise<TranscriptEntry | null> = renameTranscript,
	onRenamed?: (saved: SaveTranscriptResult) => void,
) {
	let current = saved
	let appliedName = initialName
	for (;;) {
		const desiredName = latestName()
		if (!desiredName || desiredName === appliedName) return current
		const renamed = await rename(current.recordPath, desiredName)
		if (!renamed) return current
		current = { recordPath: renamed.path, mediaPath: renamed.mediaPath ?? current.mediaPath }
		appliedName = desiredName
		onRenamed?.(current)
	}
}

/**
 * One sequential transcription queue: the model is loaded once, then every queued file runs
 * in order. Segments of the currently running file stream in live through `new_segment`.
 */
export function useTranscribeQueue(): TranscribeQueue {
	const preference = usePreferenceProvider()
	const preferenceRef = useRef(preference)
	const { setState: setErrorModal } = useContext(ErrorModalContext)

	const [jobs, setJobs] = useState<Job[]>([])
	const jobsRef = useRef<Job[]>([])
	const [activeId, setActiveId] = useState<string | null>(null)
	const activeIdRef = useRef<string | null>(null)
	const [selectedId, setSelectedId] = useState<string | null>(null)
	const selectedIdRef = useRef<string | null>(null)
	const pinnedRef = useRef(false)
	const [running, setRunning] = useState(false)
	const runningRef = useRef(false)
	const [isAborting, setIsAborting] = useState(false)
	const abortCurrentRef = useRef(false)
	const abortAllRef = useRef(false)
	const projectOperationsRef = useRef(new Map<string, Promise<unknown>>())
	/** Where each new project is saved, by job; kept after its job left the queue. */
	const savesRef = useRef(new Map<string, Promise<string | undefined>>())

	useEffect(() => {
		preferenceRef.current = preference
	}, [preference])

	const commit = useCallback((next: Job[]) => {
		jobsRef.current = next
		setJobs(next)
	}, [])

	const patch = useCallback(
		(id: string, changes: Partial<Job>) => {
			commit(jobsRef.current.map((job) => (job.id === id ? { ...job, ...changes } : job)))
		},
		[commit],
	)

	const select = useCallback((id: string | null) => {
		selectedIdRef.current = id
		setSelectedId(id)
	}, [])

	const selectJob = useCallback(
		(id: string) => {
			pinnedRef.current = true
			select(id)
		},
		[select],
	)

	const serializeProjectOperation = useCallback(<T>(jobId: string, operation: () => Promise<T>): Promise<T> => {
		const previous = projectOperationsRef.current.get(jobId) ?? Promise.resolve()
		const current = previous.catch(() => undefined).then(operation)
		projectOperationsRef.current.set(jobId, current)
		void current.finally(() => {
			if (projectOperationsRef.current.get(jobId) === current) projectOperationsRef.current.delete(jobId)
		})
		return current
	}, [])

	useEffect(() => {
		const unlisteners: Promise<UnlistenFn>[] = []

		unlisteners.push(
			listen<number>('transcribe_progress', ({ payload }) => {
				const id = activeIdRef.current
				if (id && payload >= 0 && payload <= 100) patch(id, { progress: payload })
			}),
		)
		unlisteners.push(
			listen<Segment>('new_segment', ({ payload }) => {
				const id = activeIdRef.current
				if (!id) return
				commit(jobsRef.current.map((job) => (job.id === id ? { ...job, segments: [...job.segments, payload] } : job)))
			}),
		)

		return () => {
			unlisteners.forEach((promise) => promise.then((unlisten) => unlisten()))
		}
	}, [commit, patch])

	const failPending = useCallback(
		(message: string) => {
			commit(jobsRef.current.map((job) => (job.status === 'queued' || job.status === 'running' ? { ...job, status: 'error', error: message } : job)))
		},
		[commit],
	)

	const [batch, setBatch] = useState<BatchProgress | null>(null)
	const [batchSummary, setBatchSummary] = useState<BatchSummary | null>(null)
	const { exportJob, exportFinished, startRun, exportedInRun } = useAutoExport({ jobsRef, patch })

	/** Auto-save a finished job into the store. Not awaited: saving never delays or breaks the queue, failures go to the console. */
	const persist = useCallback(
		(job: Job, { segments, processed_path }: Transcript) => {
			const current = preferenceRef.current
			if (!current.saveTranscripts || segments.length === 0) return
			const saving = saveTranscript({
				name: job.name,
				sourcePath: job.path,
				projectsPath: current.projectsPath,
				moveSourceMedia: job.source === 'record' || job.source === 'url',
				segments,
				processedPath: processed_path,
				language: current.modelOptions.lang,
				modelPath: current.modelPath,
			})
			savesRef.current.set(
				job.id,
				saving.then((saved) => saved?.recordPath),
			)
			void saving.then((saved) => {
				if (!saved) return
				// The staged media may be gone now: play the project's copy, before any slower title reconciliation.
				patch(job.id, { savedPath: saved.recordPath, path: saved.mediaPath, processedFile: saved.processedFile })
				void serializeProjectOperation(job.id, async () => {
					await reconcileProjectName(
						job.name,
						saved,
						() => jobsRef.current.find((candidate) => candidate.id === job.id)?.name,
						renameTranscript,
						(step) => patch(job.id, { savedPath: step.recordPath, path: step.mediaPath }),
					)
					notifyTranscriptsChanged()
				})
			})
		},
		[patch, serializeProjectOperation],
	)

	const runLoop = useCallback(async () => {
		if (runningRef.current) return
		runningRef.current = true
		setRunning(true)
		abortAllRef.current = false
		setIsAborting(false)
		startKeepAwake(KEEP_AWAKE.queue)
		let completedAny = false
		const runStartedAt = Date.now()
		const runTotal = jobsRef.current.filter((job) => job.status === 'queued').length
		const runIds = new Set(jobsRef.current.filter((job) => job.status === 'queued').map((job) => job.id))
		let runDone = 0
		let runSeconds = 0
		startRun()
		if (runTotal > 1) {
			setBatchSummary(null)
			setBatch({ total: runTotal, done: 0, startedAt: runStartedAt, secondsPerFile: null })
		}

		try {
			const current = preferenceRef.current
			if (!current.modelPath) {
				failPending(m.noModelSelected())
				toast.error(m.noModelSelected(), { position: 'bottom-center' })
				return
			}

			// Once the GPU runs out of memory the rest of the run stays on the CPU, and so does
			// this model on every later launch: a loaded model that fits can still overflow once
			// the working buffers of a long file or diarization arrive.
			let onCpu = current.noGpu || gpuOutOfMemoryBefore(current.modelPath)
			let shared: Record<string, unknown>
			try {
				await waitForLiveIdle() // a live session holds the server's model
				const loadResult = await invoke<string>('load_model', {
					modelPath: current.modelPath,
					gpuDevice: current.gpuDevice,
					noGpu: onCpu,
					unloadTimeoutMinutes: current.unloadTimeoutMinutes,
				}).catch(loadedUnlessBusy)
				if (loadResult === 'gpu_fallback') toast.warning(m.gpuFallbackToCpu(), { position: 'bottom-center', duration: 8000 })
				shared = await buildSharedOptions(current)
			} catch (error) {
				const { message } = errorParts(error)
				failPending(message)
				setErrorModal?.({ log: message, open: true })
				return
			}

			while (!abortAllRef.current) {
				await waitForLiveIdle()
				const next = jobsRef.current.find((job) => job.status === 'queued')
				if (!next) break

				activeIdRef.current = next.id
				setActiveId(next.id)
				if (!pinnedRef.current) select(next.id)
				patch(next.id, { status: 'running', progress: 0, segments: [], error: undefined })
				abortCurrentRef.current = false

				const startedAt = performance.now()
				try {
					const result = await invoke<Transcript>('transcribe', {
						options: {
							path: next.path,
							...withoutUnsupportedOptions(preferenceRef.current.modelOptions, preferenceRef.current.modelMetadata?.capabilities),
							...shared,
							keep_processed: Boolean(next.savedPath || preferenceRef.current.saveTranscripts),
						},
					})
					// A cancelled run over a transcript (`next.segments`, from before it started) leaves that transcript as it was.
					const keepsOld = next.segments.length > 0 && (abortCurrentRef.current || abortAllRef.current)
					if (keepsOld) result.segments = next.segments
					const seconds = Math.round((performance.now() - startedAt) / 1000)
					patch(next.id, { status: 'done', progress: 100, segments: result.segments, seconds })
					completedAny = true
					runDone += 1
					runSeconds += seconds
					if (runTotal > 1) setBatch({ total: runTotal, done: runDone, startedAt: runStartedAt, secondsPerFile: runSeconds / runDone })
					if (!next.savedPath) persist(next, result)
					else if (!keepsOld) {
						// Behind any rename that is going on, and to the path it leaves: never the folder's old name.
						void serializeProjectOperation(next.id, async () => {
							const savedPath = jobsRef.current.find((candidate) => candidate.id === next.id)?.savedPath
							const stored = savedPath && (await updateTranscription(savedPath, result.segments, result.processed_path))
							if (stored) patch(next.id, { processedFile: stored.processedFile })
							if (stored) notifyTranscriptsChanged()
						})
					}
					if (!abortCurrentRef.current && !abortAllRef.current) void exportJob(next, result.segments)
				} catch (error) {
					if (abortCurrentRef.current || abortAllRef.current) {
						patch(next.id, { status: 'cancelled', progress: 0 })
					} else {
						const { code, message } = errorParts(error)
						if (!onCpu && isGpuOutOfMemory(code, message) && (await reloadOnCpu(current))) {
							onCpu = true
							rememberGpuOutOfMemory(current.modelPath)
							toast.warning(m.gpuFallbackToCpu(), { position: 'bottom-center', duration: 8000 })
							// Back to the queue for one more try; on the CPU an overflow is the plain error.
							patch(next.id, { status: 'queued', progress: 0, segments: next.segments })
							continue
						}
						patch(next.id, { status: 'error', progress: 0, error: message, ...(next.segments.length > 0 && { segments: next.segments }) })
						const userError = Boolean(code && isUserError(code))
						if (userError) {
							toast.error(`${m.error()}: ${message}`, { position: 'bottom-center' })
						} else {
							setErrorModal?.({ log: message, open: true })
							// A dead sidecar or an unloaded model fails every following file the same way.
							const fatal = fatalRunError(code, message)
							if (fatal) {
								toast.error(fatal === 'no_model' ? m.noModelLoadedBatchStopped() : m.transcribeEngineStoppedBatchStopped(), {
									position: 'bottom-center',
								})
								failPending(message)
								break
							}
						}
					}
				} finally {
					abortCurrentRef.current = false
					setIsAborting(false)
				}
			}

			if (abortAllRef.current) {
				commit(jobsRef.current.map((job) => (job.status === 'queued' ? { ...job, status: 'cancelled' } : job)))
			}
		} finally {
			stopKeepAwake(KEEP_AWAKE.queue)
			activeIdRef.current = null
			setActiveId(null)
			runningRef.current = false
			setRunning(false)
			setIsAborting(false)

			setBatch(null)
			if (completedAny && runTotal > 1) {
				// Export results may still be landing; wait for the ones this run started.
				await new Promise((resolve) => setTimeout(resolve, 50))
				const results = exportedInRun()
				const counts = summarizeResults(results)
				const summary: BatchSummary = {
					total: runTotal,
					seconds: Math.round((Date.now() - runStartedAt) / 1000),
					...counts,
					folder: sharedFolder(results),
					exceptions: jobsRef.current
						.filter((job) => runIds.has(job.id) && job.exported && job.exported.status !== 'exported')
						.map((job) => ({ name: job.name, detail: job.exported?.detail ?? job.exported?.status ?? '' })),
				}
				setBatchSummary(summary)
				const exportedLine = preferenceRef.current.autoExport.enabled
					? m.batchFinishedExported({ count: String(counts.exported + counts.fallback) })
					: m.batchFinishedFiles({ count: String(runDone) })
				void notify(m.batchFinishedTitle(), exportedLine)
			}
			if (completedAny) {
				const finished = preferenceRef.current
				if (finished.soundOnFinish) new Audio(successSound).play()
				if (finished.focusOnFinish) {
					webview.getCurrentWebviewWindow().unminimize()
					webview.getCurrentWebviewWindow().setFocus()
				}
			}

			// A file enqueued while the loop was winding down would otherwise stay queued forever.
			if (!abortAllRef.current && jobsRef.current.some((job) => job.status === 'queued')) void runLoop()
		}
	}, [commit, exportJob, exportedInRun, failPending, patch, persist, select, serializeProjectOperation, setErrorModal, startRun])

	const unexportedCount = jobs.filter((job) => job.status === 'done' && job.segments.length > 0 && !job.exported).length

	const dismissBatchSummary = useCallback(() => setBatchSummary(null), [])

	const transcribeJob = useCallback(
		(jobId: string, again = false) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId)
			if (!job?.hydrated || !job.savedPath || !job.path || !['done', 'error', 'cancelled'].includes(job.status) || (job.segments.length && !again)) return
			pinnedRef.current = true
			commit(jobsRef.current.map((candidate) => (candidate.id === jobId ? { ...candidate, status: 'queued', progress: 0, error: undefined } : candidate)))
			select(jobId)
			void runLoop()
		},
		[commit, runLoop, select],
	)

	const enqueue = useCallback(
		(files: EnqueueItem[]) => {
			const accepted = files.filter((file) => validPath(file.path.toLowerCase()))
			if (accepted.length === 0) {
				if (files.length > 0) toast.error(m.supportsFormats(), { position: 'bottom-center' })
				return
			}

			const created: Job[] = accepted.map((file) => ({
				id: nextJobId(),
				// A re-transcribed project keeps its own title: prefixing it again would grow
				// "File-multi" into "File-File-multi" on every run.
				name: file.projectName ?? autoProjectName(file.name, file.source ?? 'file'),
				path: file.path,
				source: file.source ?? 'file',
				status: 'queued',
				progress: 0,
				segments: [],
			}))
			commit([...jobsRef.current, ...created])
			if (!selectedIdRef.current) select(created[0].id)
			void runLoop()
		},
		[commit, runLoop, select],
	)

	/** Load a saved transcript as the whole session: one finished job the done view can render. */
	const hydrate = useCallback(
		(record: TranscriptRecord, savedPath: string, audioPath?: string | null, source?: ProjectSource) => {
			// Opening an older Recent while a run is active remains disallowed. A recording finish is
			// different: its durable project must enter the session even if another job is running.
			if (runningRef.current && source !== 'record') return null
			const id = nextJobId()
			const job: Job = {
				id,
				name: record.name,
				// The project folder's own copy of the media, else the original path it came from.
				path: audioPath || record.sourcePath,
				processedFile: record.processedAudioFile,
				source,
				status: 'done',
				progress: 100,
				segments: record.segments,
				savedPath,
				hydrated: true,
				summary: record.summary,
				thread: record.thread,
				speakerNames: record.speakerNames,
				meeting: record.meeting,
			}
			pinnedRef.current = true
			commit(runningRef.current ? [...jobsRef.current, job] : [job])
			select(job.id)
			return id
		},
		[commit, select],
	)

	const renameJob = useCallback(
		async (jobId: string, name: string, ifName?: string) => {
			const next = name.trim()
			if (!next) return false
			return serializeProjectOperation(jobId, async () => {
				const job = jobsRef.current.find((candidate) => candidate.id === jobId)
				if (!job || (ifName !== undefined && job.name !== ifName)) return false
				if (!job.savedPath) {
					patch(jobId, { name: next })
					return true
				}
				const renamed = await renameTranscript(job.savedPath, next)
				if (!renamed) return false
				const latest = jobsRef.current.find((candidate) => candidate.id === jobId)
				patch(jobId, {
					...(latest?.name === job.name || latest?.name === next ? { name: next } : {}),
					savedPath: renamed.path,
					path: renamed.mediaPath ?? job.path,
				})
				notifyTranscriptsChanged()
				return true
			})
		},
		[patch, serializeProjectOperation],
	)

	const whenSaved = useCallback(async (jobId: string) => {
		const job = jobsRef.current.find((candidate) => candidate.id === jobId)
		return job?.savedPath ?? savesRef.current.get(jobId)
	}, [])

	const previewJobName = useCallback((jobId: string, name: string) => patch(jobId, { name }), [patch])

	const edits = useJobEdits({ jobsRef, commit, savesRef })

	const cancelCurrent = useCallback(() => {
		if (!activeIdRef.current) return
		abortCurrentRef.current = true
		setIsAborting(true)
		emit('abort_transcribe')
	}, [])

	const cancelAll = useCallback(() => {
		abortAllRef.current = true
		abortCurrentRef.current = true
		setIsAborting(true)
		emit('abort_transcribe')
		commit(jobsRef.current.map((job) => (job.status === 'queued' ? { ...job, status: 'cancelled' } : job)))
	}, [commit])

	const reset = useCallback(() => {
		if (runningRef.current) cancelAll()
		pinnedRef.current = false
		commit([])
		select(null)
	}, [cancelAll, commit, select])

	// A deleted project leaves the session with its file, and only it: another file's run goes on.
	useEffect(() => {
		const close = (event: Event) => {
			const gone = jobsRef.current.find((job) => job.savedPath === (event as CustomEvent<string>).detail)
			if (!gone) return
			if (activeIdRef.current === gone.id) cancelCurrent()
			const rest = jobsRef.current.filter((job) => job !== gone)
			commit(rest)
			if (selectedIdRef.current !== gone.id) return
			pinnedRef.current = false
			select((rest.find((job) => job.id === activeIdRef.current) ?? rest[0])?.id ?? null)
		}
		window.addEventListener(TRANSCRIPT_DELETED_EVENT, close)
		return () => window.removeEventListener(TRANSCRIPT_DELETED_EVENT, close)
	}, [cancelCurrent, commit, select])

	const selectedJob = jobs.find((job) => job.id === selectedId) ?? null
	const hasResults = jobs.some((job) => job.segments.length > 0)

	return {
		jobs,
		activeId,
		selectedId,
		selectedJob,
		running,
		isAborting,
		hasResults,
		selectJob,
		enqueue,
		transcribeJob,
		hydrate,
		...edits,
		whenSaved,
		renameJob,
		previewJobName,
		cancelCurrent,
		cancelAll,
		reset,
		batch,
		batchSummary,
		dismissBatchSummary,
		unexportedCount,
		exportFinished,
	}
}
