import { useCallback, type RefObject } from 'react'
import type { Segment, SpeakerNames } from '~/lib/transcript'
import {
	changed,
	firstPath,
	updateTranscriptSegments,
	updateTranscriptSpeakerNames,
	updateTranscriptSummary,
	updateTranscriptThread,
	type AiThreadEntry,
	type Change,
} from '~/lib/transcripts-store'
import type { Job } from './use-transcribe-queue'

interface JobEditsDeps {
	jobsRef: RefObject<Job[]>
	commit: (next: Job[]) => void
	/** Where each new project is saved, by job; kept after its job left the queue. */
	savesRef: RefObject<Map<string, Promise<string | undefined>>>
}

const sameProject = (job: Job, savedPath?: string) => Boolean(savedPath && job.savedPath && firstPath(job.savedPath) === firstPath(savedPath))

/**
 * The changes the reader and the AI make to a finished job: on screen at once, and in its project's
 * file. The write is fire-and-forget: an unwritable file must not cost the user what is on screen.
 */
export function useJobEdits({ jobsRef, commit, savesRef }: JobEditsDeps) {
	/** Changes the job with this id, or with this project open under another id; then writes the change to the project. */
	const edit = useCallback(
		(jobId: string, savedPath: string | undefined, change: (job: Job) => Partial<Job> | null, write: (path: string, job?: Job) => Promise<unknown>) => {
			const job = jobsRef.current.find((candidate) => candidate.id === jobId || sameProject(candidate, savedPath))
			let next: Job | undefined
			if (job) {
				const changes = change(job)
				if (!changes) return
				next = { ...job, ...changes }
				commit(jobsRef.current.map((candidate) => (candidate === job ? next! : candidate)))
			}
			const path = job?.savedPath ?? savedPath
			if (path) void write(path, next)
			// A new file's project may still be on its way to the disk.
			else void savesRef.current.get(jobId)?.then((saved) => saved && write(saved, next))
		},
		[commit, jobsRef, savesRef],
	)

	const editSegments = useCallback(
		(jobId: string, change: (segments: Segment[]) => Segment[] | null) =>
			edit(
				jobId,
				undefined,
				(job) => {
					const segments = change(job.segments)
					return segments && { segments }
				},
				async (path, job) => job && updateTranscriptSegments(path, job.segments),
			),
		[edit],
	)

	const setSegments = useCallback((jobId: string, segments: Segment[]) => editSegments(jobId, () => segments), [editSegments])

	const updateSegmentText = useCallback(
		(jobId: string, segmentIndex: number, text: string) =>
			editSegments(jobId, (segments) => {
				const segment = segments[segmentIndex]
				if (!segment || segment.text === text) return null
				return segments.map((item, index) => (index === segmentIndex ? { ...item, text } : item))
			}),
		[editSegments],
	)

	const setSegmentSpeaker = useCallback(
		(jobId: string, segmentIndex: number, speaker: number) =>
			editSegments(jobId, (segments) => {
				const segment = segments[segmentIndex]
				if (!segment || segment.speaker === speaker) return null
				return segments.map((item, index) => (index === segmentIndex ? { ...item, speaker } : item))
			}),
		[editSegments],
	)

	const setJobSummary = useCallback(
		(jobId: string, summary: Change<string>, savedPath?: string) =>
			edit(
				jobId,
				savedPath,
				(job) => {
					const next = changed(summary, job.summary ?? '')
					return next === job.summary ? null : { summary: next }
				},
				(path, job) => updateTranscriptSummary(path, job?.summary ?? summary),
			),
		[edit],
	)

	const setJobThread = useCallback(
		(jobId: string, thread: Change<AiThreadEntry[]>, savedPath?: string) =>
			edit(
				jobId,
				savedPath,
				(job) => ({ thread: changed(thread, job.thread ?? []) }),
				(path, job) => updateTranscriptThread(path, job?.thread ?? thread),
			),
		[edit],
	)

	const setSpeakerName = useCallback(
		(jobId: string, speaker: number, name: string) =>
			edit(
				jobId,
				undefined,
				(job) => {
					const next = name.trim()
					if ((job.speakerNames?.[speaker] ?? '') === next) return null
					const speakerNames: SpeakerNames = { ...job.speakerNames }
					if (next) speakerNames[speaker] = next
					else delete speakerNames[speaker]
					return { speakerNames }
				},
				async (path, job) => job?.speakerNames && updateTranscriptSpeakerNames(path, job.speakerNames),
			),
		[edit],
	)

	return { setSegments, updateSegmentText, setSegmentSpeaker, setJobSummary, setJobThread, setSpeakerName }
}
