import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { autoProjectName } from '~/lib/project-name'
import { forgetRecovered } from '~/lib/recording-session'
import type { Segment } from '~/lib/transcript'
import { notifyTranscriptsChanged, readTranscript, saveTranscript, transcriptsFolder, updateTranscription } from '~/lib/transcripts-store'
import { usePreferenceProvider } from '~/providers/preference'

/**
 * Phone recordings land in Recents. Like every recording they are always kept; the "save projects"
 * switch is about files the user picked, which stay where they were either way.
 *
 * A phone recording is transcribed entirely in Rust, so it never passes through the transcribe
 * queue that normally persists a finished job. Without this listener the result exists only as a
 * `handoff_activity` event and disappears the moment the app is closed.
 *
 * The Settings → Phone section listens to the same event, but it is mounted only while that modal
 * is open — and a phone transcription is by definition something that arrives while the user is
 * doing something else. This component is mounted once for the app's lifetime instead.
 */

interface HandoffActivity {
	state: 'receiving' | 'loading_model' | 'transcribing' | 'done' | 'error'
	message?: string | null
	/** Absolute path of the saved phone audio. Only on `done`; either spelling is accepted. */
	savedPath?: string | null
	saved_path?: string | null
	/** Everything below is only present on `done`, and only once the backend supplies it. */
	segments?: Segment[] | null
	language?: string | null
	modelPath?: string | null
	model_path?: string | null
	name?: string | null
	/** The processed copy the segments were heard in, ours to keep. */
	processedPath?: string | null
}

/**
 * Puts the transcript into the project this very recording already has, if it has one: after a failed
 * transcription the phone sends it again, and DIBE may have been reopened and made a project of the
 * audio meanwhile. A transcript that is there stays, for the user may have corrected it.
 * @returns null when there is no such project, else whether it now has a transcript.
 */
async function intoExistingProject(sourcePath: string, segments: Segment[], processedPath: string | undefined, projectsPath?: string | null) {
	const projects = await transcriptsFolder(projectsPath)
	const project = await invoke<string | null | undefined>('project_of_recording', { path: sourcePath, projects })
	const record = project ? await readTranscript(project) : null
	if (!project || !record) return null
	return record.segments.length > 0 || segments.length === 0 || Boolean(await updateTranscription(project, segments, processedPath))
}

function isSegment(value: unknown): value is Segment {
	if (typeof value !== 'object' || value === null) return false
	const candidate = value as Partial<Segment>
	return typeof candidate.text === 'string' && typeof candidate.start === 'number' && typeof candidate.stop === 'number'
}

/** Keep only well-formed segments. */
function usableSegments(payload: HandoffActivity): Segment[] {
	return Array.isArray(payload.segments) ? payload.segments.filter(isSegment) : []
}

export default function HandoffTranscriptSaver() {
	const preference = usePreferenceProvider()
	// The listener is registered once; reading the preference through a ref keeps it current.
	const preferenceRef = useRef(preference)
	// Guards against saving the same recording twice (a re-emitted event, a remount in dev).
	const savedRef = useRef(new Set<string>())

	useEffect(() => {
		preferenceRef.current = preference
	}, [preference])

	useEffect(() => {
		let unlisten: UnlistenFn | undefined
		let cancelled = false

		const pending = listen<HandoffActivity>('handoff_activity', ({ payload }) => {
			if (payload?.state !== 'done') return

			const segments = usableSegments(payload)
			const sourcePath = payload.savedPath ?? payload.saved_path ?? ''
			// No words were heard, but the audio is still the user's recording.
			if (segments.length === 0 && !sourcePath) return

			const name = autoProjectName(payload.name?.trim() || m.phoneRecording(), 'record')
			const key = sourcePath || `${name}:${segments.length}:${segments[0].start}`
			if (savedRef.current.has(key)) return
			savedRef.current.add(key)

			const save = async () => {
				const { projectsPath } = preferenceRef.current
				const processedPath = payload.processedPath ?? undefined
				// Not knowing is no reason to lose it: at worst the recording has two projects.
				const existing = await intoExistingProject(sourcePath, segments, processedPath, projectsPath).catch(() => null)
				const saved =
					existing ??
					(await saveTranscript({
						name,
						sourcePath,
						projectsPath,
						moveSourceMedia: true,
						segments,
						processedPath,
						language: payload.language ?? undefined,
						modelPath: payload.modelPath ?? payload.model_path ?? null,
					}))
				if (!saved) {
					// Let it be retried if the same recording is announced again.
					savedRef.current.delete(key)
					return
				}
				if (sourcePath) void forgetRecovered(sourcePath)
				notifyTranscriptsChanged()
				// Quiet, non-modal: the transcription happened while the user was looking elsewhere,
				// so a single line telling them where it went is worth more than silence.
				toast.success(m.phoneTranscriptionSaved(), { description: name, position: 'bottom-right' })
			}
			// Fire-and-forget, like the queue's own persist: saving must never block the UI.
			void save()
		})

		void pending.then((fn) => {
			if (cancelled) fn()
			else unlisten = fn
		})

		return () => {
			cancelled = true
			unlisten?.()
		}
	}, [])

	return null
}
