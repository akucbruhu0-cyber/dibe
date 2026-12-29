/**
 * Runs the real `useHandoffSession` hook in node: real React, real outbox and
 * handoff modules. Only the edges are fakes: IndexedDB, the microphone, the
 * wasm client and the toasts.
 */
import { registerHooks } from 'node:module'
import { setImmediate } from 'node:timers'

const src = new URL('../src/', import.meta.url)
const fakes = (globalThis.fakes = {})
const fakeModule = (code) => `data:text/javascript,${encodeURIComponent(code)}`

registerHooks({
	resolve(specifier, context, next) {
		if (specifier === 'idb') return next(fakeModule('export const openDB = (...args) => fakes.openDB(...args)'), context)
		if (specifier === 'sonner') return next(fakeModule('export const toast = fakes.toast'), context)
		if (specifier.endsWith('/wasm/handoff_wasm.js'))
			return next(fakeModule('export default async () => {}; export const HandoffClient = { create: async () => fakes.client }'), context)
		if (specifier.startsWith('~/')) return next(new URL(`${specifier.slice(2)}.ts`, src).href, context)
		if (specifier === './pairing') return next('./pairing.ts', context)
		return next(specifier, context)
	},
	load(url, context, next) {
		const loaded = next(url, context)
		if (!url.endsWith('/src/lib/handoff.ts')) return loaded
		return { ...loaded, source: String(loaded.source).replaceAll('import.meta.env.BASE_URL', "'/'") }
	},
})

const define = (name, value) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })

/* The little of a DOM that react-dom needs to mount a component drawing nothing. */
const element = (nodeType, extra) => Object.assign(new EventTarget(), { nodeType, ...extra })
const windowEvents = new EventTarget()
define('window', globalThis)
define('addEventListener', windowEvents.addEventListener.bind(windowEvents))
define('removeEventListener', windowEvents.removeEventListener.bind(windowEvents))
define('isSecureContext', true)
define('HTMLIFrameElement', class {})
define('document', element(9, { baseURI: 'http://localhost/', visibilityState: 'visible', activeElement: null }))
define('history', { replaceState: () => {} })
define('IS_REACT_ACT_ENVIRONMENT', true)

/* ------------------------------------------------------------ IndexedDB --- */

const clone = (value) => structuredClone(value)

/** One store, one transaction at a time, in the order they were opened. */
function fakeDb(rows) {
	let tail = Promise.resolve()
	const store = {
		get: async (key) => clone(rows.get(key)),
		put: async (value) => void rows.set(value.id, clone(value)),
	}
	const single = (work) => {
		const result = tail.then(work)
		tail = result.catch(() => {})
		return result
	}
	return {
		get: (_name, key) => single(() => store.get(key)),
		put: (_name, value) => single(() => store.put(value)),
		delete: (_name, key) => single(() => void rows.delete(key)),
		count: () => single(() => rows.size),
		getAll: () => single(() => [...rows.values()].map(clone)),
		getAllFromIndex: () => single(() => [...rows.values()].sort((a, b) => a.createdAt - b.createdAt).map(clone)),
		transaction: () => {
			let finish
			const done = new Promise((resolve) => (finish = resolve))
			const turn = tail
			tail = done
			// Like a browser, commit once nothing more is asked of the transaction.
			let pending = 0
			const run = async (work) => {
				pending++
				await turn
				const result = await work()
				pending--
				setImmediate(() => pending === 0 && finish())
				return result
			}
			return { store: { get: (key) => run(() => store.get(key)), put: (value) => run(() => store.put(value)) }, done }
		},
	}
}

/* ----------------------------------------------------------- microphone --- */

class FakeRecorder {
	static isTypeSupported = (type) => type.startsWith('audio/webm')
	state = 'inactive'
	mimeType = 'audio/webm'
	/** What the browser still has to hand over once it is told to stop. */
	tail = 16
	constructor() {
		fakes.recorder = this
	}
	start() {
		this.state = 'recording'
	}
	chunk(size) {
		this.ondataavailable({ data: new Blob([new Uint8Array(size).fill(fakes.voice)], { type: this.mimeType }) })
	}
	stop() {
		if (this.state === 'inactive') return
		this.state = 'inactive'
		setImmediate(() => {
			this.chunk(this.tail)
			this.onstop()
		})
	}
}

/* -------------------------------------------------------------- session --- */

const endpointId = 'a'.repeat(64)

/** Fresh phone: nothing stored, paired, talking to a desktop with this cap. */
export function newPhone({ maxAudioBytes = 512 * 1024 * 1024 } = {}) {
	const peer = { endpointId, token: 'c'.repeat(32), deviceId: 'phone-1', invitationToken: 'b'.repeat(32) }
	const local = new Map([['vibe.handoff.peer', JSON.stringify(peer)]])
	fakes.rows ??= new Map()
	fakes.rows.clear()
	fakes.openDB = async () => (fakes.db ??= fakeDb(fakes.rows))
	fakes.toasts.length = 0
	fakes.uploads = []
	fakes.reloads = []
	fakes.micRequests = 0
	fakes.voice = 1
	/** Decides what the desktop answers; `null` leaves the stream open. */
	fakes.answer = () => [{ type: 'done', text: 'hello' }]
	fakes.client = {
		pair: async () => peer,
		fetch_capabilities: async () => ({ type: 'capabilities', modelLoaded: true, languages: [], languageDetection: true, maxAudioBytes }),
		send_recording: (_endpoint, _token, _filename, _mime, _lang, _translate, bytes) => {
			const upload = { voice: bytes[0], size: bytes.length }
			fakes.uploads.push(upload)
			return new ReadableStream({
				start(controller) {
					upload.event = (event) => controller.enqueue(event)
					const events = fakes.answer(upload)
					for (const event of events ?? []) controller.enqueue(event)
					if (events) controller.close()
				},
			})
		},
	}
	define('location', { hash: '', pathname: '/', search: '', reload: () => fakes.reloads.push([...fakes.rows.keys()]) })
	define('localStorage', {
		getItem: (key) => local.get(key) ?? null,
		setItem: (key, value) => local.set(key, value),
		removeItem: (key) => local.delete(key),
	})
	define('navigator', {
		userAgent: 'iPhone Safari',
		mediaDevices: {
			getUserMedia: async () => {
				fakes.micRequests++
				return { getTracks: () => [] }
			},
		},
	})
	define('MediaRecorder', FakeRecorder)
	document.visibilityState = 'visible'
	return fakes
}

fakes.toasts = []
const say = (title, options) => fakes.toasts.push(`${title}: ${options?.description ?? ''}`)
fakes.toast = { warning: say, error: say }

const React = await import('react')
const { createRoot } = await import('react-dom/client')
const { useHandoffSession } = await import('../src/lib/use-handoff-session.ts')

/** Let every pending promise, stream read and database turn finish. */
export const settle = () =>
	React.act(async () => {
		for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve))
	})

/** Run something the user or the browser does, then let the app react to it. */
export async function act(work) {
	await React.act(async () => void work())
	await settle()
}

let unmount

/** Open the page. Opening it again is a reload: only the database survives. */
export async function openPage() {
	await unmount?.()
	const page = {}
	const root = createRoot(element(1, { tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: document }))
	const Probe = () => {
		page.app = useHandoffSession()
		return null
	}
	await act(() => root.render(React.createElement(Probe)))
	unmount = () => React.act(async () => root.unmount())
	return page
}

export const closePage = () => unmount?.()

export async function record(page, sizes) {
	await act(() => page.app.startRecording())
	for (const size of sizes) if (fakes.recorder.state === 'recording') await act(() => fakes.recorder.chunk(size))
}

export const networkBack = () => act(() => window.dispatchEvent(new Event('online')))
export const cameToFront = () => act(() => document.dispatchEvent(new Event('visibilitychange')))
define('dispatchEvent', windowEvents.dispatchEvent.bind(windowEvents))
