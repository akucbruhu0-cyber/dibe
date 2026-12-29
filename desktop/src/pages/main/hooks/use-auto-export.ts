import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { toast } from 'sonner'
import { openPath } from '~/lib/app'
import { exportTranscript, sharedFolder, summarizeResults, tauriExportIo, type AutoExportResult } from '~/lib/auto-export'
import type { Segment } from '~/lib/transcript'
import { m } from '~/paraglide/messages.js'
import { usePreferenceProvider } from '~/providers/preference'
import type { Job } from './use-transcribe-queue'

interface AutoExportDeps {
	jobsRef: RefObject<Job[]>
	patch: (id: string, changes: Partial<Job>) => void
}

/** Writes finished transcripts in the auto-export formats, and remembers how that went for the run's summary. */
export function useAutoExport({ jobsRef, patch }: AutoExportDeps) {
	const preference = usePreferenceProvider()
	const preferenceRef = useRef(preference)
	useEffect(() => {
		preferenceRef.current = preference
	}, [preference])
	const runResultsRef = useRef<Map<string, AutoExportResult>>(new Map())

	const startRun = useCallback(() => void (runResultsRef.current = new Map()), [])
	const exportedInRun = useCallback(() => [...runResultsRef.current.values()], [])

	/**
	 * Write a finished transcript in the auto-export formats. Never throws and never touches
	 * the job's status: the transcription succeeded whatever happens to the files.
	 */
	const exportJob = useCallback(
		async (job: Job, segments: Segment[]): Promise<AutoExportResult | null> => {
			const current = preferenceRef.current
			if (!current.autoExport.enabled || segments.length === 0) return null
			const result = await exportTranscript(
				{ name: job.name, path: job.path, segments, summary: job.summary, speakerNames: job.speakerNames, meeting: job.meeting },
				current.autoExport,
				{
					direction: current.textAreaDirection,
					theme: current.exportOptions.theme,
					showTimestamps: current.exportOptions.showTimestamps,
					showSpeakers: current.exportOptions.showSpeakers,
					speakerLabel: m.speakerPrefix(),
					labels: { transcript: m.exportTranscript(), summary: m.exportSummary() },
				},
				tauriExportIo(current.projectsPath),
				{ skipped: (names) => m.autoExportSkipped({ names }), fallback: m.autoExportFallback() },
			)
			patch(job.id, { exported: result })
			runResultsRef.current.set(job.id, result)
			return result
		},
		[patch],
	)

	/** "Export all": catch up every finished job with nothing written, with the current settings. */
	const exportFinished = useCallback(async () => {
		const pending = jobsRef.current.filter((job) => job.status === 'done' && job.segments.length > 0 && !job.exported)
		const results: AutoExportResult[] = []
		for (const job of pending) {
			const result = await exportJob(job, job.segments)
			if (result) results.push(result)
		}
		if (results.length === 0) return
		const counts = summarizeResults(results)
		const folder = sharedFolder(results)
		toast.success(m.batchFinishedExported({ count: String(counts.exported + counts.fallback) }), {
			position: 'bottom-center',
			...(folder ? { action: { label: m.openFolder(), onClick: () => void openPath({ name: '', path: folder }) } } : {}),
		})
	}, [exportJob, jobsRef])

	return { exportJob, exportFinished, startRun, exportedInRun }
}
