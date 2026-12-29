import { invoke } from '@tauri-apps/api/core'

/**
 * Writes a line to the console and to the app's log file, which the console never reaches: what a
 * recording's end looked like from the webview must be readable after the user reports it.
 */
export function logToFile(level: 'info' | 'warn' | 'error', message: string) {
	console[level](message)
	try {
		void Promise.resolve(invoke('log_frontend', { level, message })).catch(() => {})
	} catch {
		// No backend (tests, the browser mock): the console has it.
	}
}

/**
 * Lets the backend drop its copy of a recording, once a project holds it: until then the backend
 * offers the file again at every launch. Never throws; a copy left behind is only offered again.
 */
export async function forgetRecovered(path: string) {
	try {
		await invoke('forget_recovered', { path })
	} catch (error) {
		console.error(`could not forget the recovered recording ${path}:`, error)
	}
}

/** The event being handled right now (a click, a key) and what it hit, for a stop nobody expected. */
function currentEvent() {
	const event = typeof window === 'undefined' ? undefined : (window as Window & { event?: Event }).event
	if (!event) return 'no DOM event'
	const target = event.target instanceof Element ? event.target.closest('button,[role],[aria-label]') ?? event.target : null
	const label = target ? (target.getAttribute('aria-label') ?? target.textContent ?? '').trim().slice(0, 40) : ''
	return `${event.type} on <${target?.tagName.toLowerCase() ?? '?'}> "${label}"`
}

// An error nobody caught can cost a recording its project without a word on screen.
if (typeof window !== 'undefined') {
	window.addEventListener('error', (event) => logToFile('error', `uncaught: ${event.message} at ${event.filename}:${event.lineno}`))
	window.addEventListener('unhandledrejection', (event) => {
		const reason = event.reason instanceof Error ? `${event.reason.message}\n${event.reason.stack}` : String(event.reason)
		logToFile('error', `unhandled rejection: ${reason}`)
	})
}

/**
 * The recording started from the main screen, the recording shortcut or the meeting prompt. They are
 * one family: the shortcut toggles a recording the main screen started and vice versa, so each one
 * has to be able to stop the other's session. Dictation keeps its own session id in the hotkey provider.
 */
let normalSessionId: string | null = null
const startedListeners = new Set<(sessionId: string) => void>()
const finishingListeners = new Set<(finishing: boolean) => void>()

/** Calls every listener; one that throws is logged, so it can never make a recording look failed. */
function notify<T>(listeners: Set<(value: T) => void>, value: T) {
	for (const listener of listeners) {
		try {
			listener(value)
		} catch (error) {
			console.error('a recording session listener failed:', error)
		}
	}
}

export function rememberNormalSession(sessionId: string) {
	normalSessionId = sessionId
	notify(startedListeners, sessionId)
}

/** Hears the id of each recording of this family as `start_record` returns it (the live transcript binds to it). */
export function onNormalSession(listener: (sessionId: string) => void) {
	startedListeners.add(listener)
	return () => void startedListeners.delete(listener)
}

/** Hears a stop start waiting for its recording to be saved (true), and that wait end (false). */
export function onNormalFinishing(listener: (finishing: boolean) => void) {
	finishingListeners.add(listener)
	return () => void finishingListeners.delete(listener)
}

/**
 * A session that already finished is ignored by `stop_record`, so a stale id is harmless. Resolves
 * once the recording is saved, which waits for the live transcript's last words first.
 */
export async function stopNormalSession() {
	if (!normalSessionId) return
	logToFile('warn', `stopNormalSession ${normalSessionId}, during ${currentEvent()}\n${new Error().stack}`)
	notify(finishingListeners, true)
	try {
		await invoke('stop_record', { sessionId: normalSessionId })
	} finally {
		notify(finishingListeners, false)
	}
}

/** Pauses (true) or resumes the running recording: nothing is saved or transcribed in between. */
export async function pauseNormalSession(paused: boolean) {
	if (!normalSessionId) return
	logToFile('info', `pauseNormalSession ${normalSessionId} paused=${paused}, during ${currentEvent()}`)
	await invoke('pause_record', { sessionId: normalSessionId, paused })
}

/** Backend errors arrive as `{ code, message }` objects, which `String()` would turn into "[object Object]". */
export function recordingErrorMessage(error: unknown): string {
	if (error instanceof Error) return error.message
	if (typeof error === 'object' && error !== null && 'message' in error) return String(error.message)
	return String(error)
}

/** `start_record` refuses with this code while another recording is running. */
export function isAlreadyRecording(error: unknown): boolean {
	return typeof error === 'object' && error !== null && 'code' in error && error.code === 'already_recording'
}
