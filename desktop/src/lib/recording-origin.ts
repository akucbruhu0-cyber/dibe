import type { Segment } from '~/lib/transcript'

/** Who started a recording; mirrors `RecordingOrigin` in src-tauri/src/recording/session.rs. */
export type RecordingOrigin = 'manual' | 'shortcut' | 'dictation' | 'meeting'

/** Payloads of `record_finish` / `record_warning` / `record_error`. Every listener hears them all, so each filters by origin. */
export interface RecordFinishPayload {
	sessionId: string
	origin: RecordingOrigin
	path: string
	name: string
	warning?: string | null
	/** A device stopped mid-recording (the others went on); `warning` says which and why. */
	deviceDisconnected?: boolean
	/** The live transcription's finals, in centiseconds; null when the recording had none. */
	liveSegments?: Segment[] | null
	/** Whether those finals cover all of the audio; null when the recording had no live transcription. */
	liveComplete?: boolean | null
	/** When the recording began, milliseconds since the epoch. */
	startedAt?: number
}

/** `record_warning`: a device stopped and the recording goes on without it. Once for each device. */
export interface RecordWarningPayload {
	sessionId: string
	origin: RecordingOrigin
	message: string
}

export interface RecordErrorPayload {
	sessionId: string
	origin: RecordingOrigin
	message: string
}

/** Whether a recording event belongs to a caller that started recordings with the given origin(s). */
export function isMine(payload: { origin: RecordingOrigin }, mine: RecordingOrigin | RecordingOrigin[]): boolean {
	return Array.isArray(mine) ? mine.includes(payload.origin) : payload.origin === mine
}
