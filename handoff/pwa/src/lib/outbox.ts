import { openDB, type DBSchema, type IDBPDatabase } from 'idb'

/**
 * Durable outbox for recordings.
 *
 * A recording exists nowhere else until the desktop accepts it: the phone is
 * the only copy. So audio is written to IndexedDB the moment it is captured —
 * before the first send is even attempted — and removed only when the desktop
 * confirms a terminal `done`. A crash, a closed tab, or a desktop that is
 * asleep therefore costs nothing but time.
 *
 * Audio is stored as an `ArrayBuffer`, not a `Blob`. WebKit has a long history
 * of bugs storing Blobs in IndexedDB (entries that read back empty or with a
 * lost type, and blobs backed by files that vanish), and an ArrayBuffer is a
 * plain structured-cloneable value with none of that baggage. The `Blob` is
 * reconstructed on read from the stored `mime`.
 */

export interface OutboxEntry {
	id: string
	createdAt: number
	filename: string
	mime: string
	/** Whisper language code, or null for auto-detect. */
	lang: string | null
	size: number
	audio: ArrayBuffer
	/** Bumped each time a send is attempted, for display only. */
	attempts: number
	lastError?: string
}

/** Metadata without the payload — what the UI lists. */
export type OutboxSummary = Omit<OutboxEntry, 'audio'>

interface HandoffDB extends DBSchema {
	recordings: {
		key: string
		value: OutboxEntry
		indexes: { createdAt: number }
	}
}

const DB_NAME = 'vibe-handoff'
const DB_VERSION = 1
const STORE = 'recordings'

/**
 * Caps. Audio is large and the browser's quota is not ours to fill. When the
 * outbox is full we do not store the *new* recording, rather than evicting an old
 * one: the new audio is still in memory and the user is told, whereas silently
 * deleting an older unsent recording destroys the only copy of something they
 * already believed was safe.
 */
export const MAX_ENTRIES = 10
export const MAX_TOTAL_BYTES = 300 * 1024 * 1024

/**
 * Recordings the phone refused to store. They are only as safe as this tab, but they are queued,
 * sent and deleted like the others: the desktop is the place that has to get them.
 */
const unsaved = new Map<string, OutboxEntry>()

/** Whether closing or reloading this page would lose a recording. */
export const holdsUnsaved = () => unsaved.size > 0

let dbPromise: Promise<IDBPDatabase<HandoffDB>> | null = null

function getDB(): Promise<IDBPDatabase<HandoffDB>> {
	if (!dbPromise) {
		dbPromise = openDB<HandoffDB>(DB_NAME, DB_VERSION, {
			upgrade(db) {
				const store = db.createObjectStore(STORE, { keyPath: 'id' })
				store.createIndex('createdAt', 'createdAt')
			},
		}).catch((err) => {
			dbPromise = null
			throw err
		})
	}
	return dbPromise
}

/**
 * Ask the browser to keep our storage. This matters far more now than it did
 * for the pairing alone: eviction would destroy queued audio.
 */
export async function requestPersistentStorage(): Promise<boolean> {
	try {
		if (!navigator.storage?.persist || !navigator.storage.persisted) return false
		if (await navigator.storage.persisted()) return true
		return await navigator.storage.persist()
	} catch {
		return false
	}
}

export async function isStoragePersisted(): Promise<boolean> {
	try {
		return (await navigator.storage?.persisted?.()) ?? false
	} catch {
		return false
	}
}

/** Oldest first — the order they are retried in. */
export async function listOutbox(): Promise<OutboxSummary[]> {
	const held = [...unsaved.values()]
	const stored = await getDB()
		.then((db) => db.getAllFromIndex(STORE, 'createdAt'))
		.catch((err) => {
			if (held.length === 0) throw err
			return []
		})
	return [...stored, ...held].map(({ audio: _audio, ...rest }) => rest)
}

export async function getEntry(id: string): Promise<OutboxEntry | undefined> {
	return unsaved.get(id) ?? (await getDB()).get(STORE, id)
}

export async function deleteEntry(id: string): Promise<void> {
	if (unsaved.delete(id)) return
	const db = await getDB()
	await db.delete(STORE, id)
}

export async function outboxCount(): Promise<number> {
	const db = await getDB()
	return db.count(STORE)
}

/** The largest recording `addRecording` would still accept next to these. */
export function outboxRoom(entries: OutboxSummary[]): number {
	if (entries.length >= MAX_ENTRIES) return 0
	return MAX_TOTAL_BYTES - entries.reduce((sum, entry) => sum + entry.size, 0)
}

/**
 * Queue a freshly captured recording, in durable storage when the phone allows it and otherwise in
 * memory. `unsaved` says why it could not be stored: it is lost if the page closes before it is sent.
 */
export async function addRecording(input: {
	blob: Blob
	filename: string
	mime: string
	lang: string | null
}): Promise<OutboxSummary & { unsaved?: string }> {
	// Persistence is requested before the first write, not after, so the very
	// first queued recording is already covered.
	await requestPersistentStorage()

	const entry: OutboxEntry = {
		id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
		createdAt: Date.now(),
		filename: input.filename,
		mime: input.mime,
		lang: input.lang,
		size: input.blob.size,
		audio: await input.blob.arrayBuffer(),
		attempts: 0,
	}
	const { audio: _audio, ...summary } = entry

	try {
		const db = await getDB()
		if (entry.size > outboxRoom(await db.getAll(STORE))) throw new Error('Too many unsent recordings are waiting.')
		await db.put(STORE, entry)
		return summary
	} catch (err) {
		unsaved.set(entry.id, entry)
		const full = err instanceof Error && err.name === 'QuotaExceededError'
		return { ...summary, unsaved: full ? 'There is no room left on this phone.' : err instanceof Error ? err.message : String(err) }
	}
}

/** Record an attempt against an entry, for display in the queue. */
export async function markAttempt(id: string, error?: string): Promise<void> {
	const held = unsaved.get(id)
	if (held) {
		unsaved.set(id, { ...held, attempts: held.attempts + 1, lastError: error ?? held.lastError })
		return
	}
	const db = await getDB()
	// One transaction, so a recording deleted in between is not written back.
	const tx = db.transaction(STORE, 'readwrite')
	const entry = await tx.store.get(id)
	if (entry) {
		entry.attempts += 1
		if (error) entry.lastError = error
		await tx.store.put(entry)
	}
	await tx.done
}

/** Reconstruct the Blob for sending. */
export function blobFor(entry: OutboxEntry): Blob {
	return new Blob([entry.audio], { type: entry.mime })
}
