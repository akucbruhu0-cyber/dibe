/**
 * Files attached to a recording: the lesson's slides, a handout, a glossary. Each is copied into the
 * project folder (`attachments/`), so every later summary and question can use it, wherever the
 * original came from or went. Files added while still recording wait beside the app's data and move
 * into the project when it is made.
 */
import * as pathApi from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'
import { attachmentKind, attachmentTooLarge, canRead, fileName, mimeType, readAttachment, type Attachment } from './ai/attachments'
import type { AiPlatform } from './ai/config'
import { ATTACHMENTS_FOLDER, readTranscript, updateTranscriptAttachments, type StoredAttachment } from './transcripts-store'

export type { StoredAttachment }

type Listener = () => void
const listeners = new Set<Listener>()

/** Called after any list changes, so every row of chips showing it reloads. */
export function onAttachmentsChanged(listener: Listener) {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}

function changed<T>(value: T) {
	for (const listener of listeners) listener()
	return value
}

/** A saved project's attached files, or none when it cannot be read. */
export async function listAttached(recordPath: string) {
	return (await readTranscript(recordPath))?.attachments ?? []
}

const MAX_NAME = 120

/** A name that stays inside the folder it is written to, whatever the source called the file. */
export function safeFileName(name: string) {
	const clean = fileName(name)
		.replace(/\p{Cc}/gu, '')
		.replace(/[<>:"|?*]/g, '_')
		.replace(/^[.\s]+|[.\s]+$/g, '')
	if (!clean) return 'file'
	if (clean.length <= MAX_NAME) return clean
	const dot = clean.lastIndexOf('.')
	const extension = dot > 0 && clean.length - dot <= 11 ? clean.slice(dot) : ''
	return clean.slice(0, MAX_NAME - extension.length) + extension
}

export class AttachmentRejected extends Error {
	constructor(
		readonly reason: 'unsupported' | 'too-large',
		readonly fileName: string,
	) {
		super(`${reason}: ${fileName}`)
	}
}

async function check(path: string, name: string) {
	if (!attachmentKind(name)) throw new AttachmentRejected('unsupported', name)
	if (await attachmentTooLarge(path)) throw new AttachmentRejected('too-large', name)
}

/** Copies `source` into `folder` under a free name, and returns that name. */
async function copyInto(folder: string, source: string, name: string) {
	await fs.mkdir(folder, { recursive: true })
	const safe = safeFileName(name)
	const dot = safe.lastIndexOf('.')
	const [stem, extension] = dot > 0 ? [safe.slice(0, dot), safe.slice(dot)] : [safe, '']
	let free = safe
	for (let n = 2; await fs.exists(await pathApi.join(folder, free)); n++) free = `${stem} (${n})${extension}`
	await fs.copyFile(source, await pathApi.join(folder, free))
	return free
}

const projectFolder = (recordPath: string) => recordPath.slice(0, Math.max(recordPath.lastIndexOf('/'), recordPath.lastIndexOf('\\')))

// One change to a project's list at a time, so two quick attaches cannot drop each other.
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(work: () => Promise<T>): Promise<T> {
	const next = queue.then(work, work)
	queue = next.catch(() => {})
	return next
}

async function storedOf(recordPath: string) {
	const record = await readTranscript(recordPath)
	if (!record) throw new Error(`transcript is not readable: ${recordPath}`)
	return record.attachments ?? []
}

async function addToProject(recordPath: string, source: string, name: string, from: StoredAttachment['source']) {
	const list = await storedOf(recordPath)
	const file = await copyInto(await pathApi.join(projectFolder(recordPath), ATTACHMENTS_FOLDER), source, name)
	const next = [...list, { id: crypto.randomUUID(), name, file: `${ATTACHMENTS_FOLDER}/${file}`, mime: mimeType(name), source: from }]
	if (!(await updateTranscriptAttachments(recordPath, next))) throw new Error(`could not save the attachment list: ${recordPath}`)
	return changed(next)
}

/** Attaches a file to a saved project. Resolves to the project's whole list. */
export function attachToProject(recordPath: string, source: string, from: StoredAttachment['source'] = 'device', name = fileName(source)) {
	return inTurn(async () => {
		await check(source, name)
		return addToProject(recordPath, source, name, from)
	})
}

export function detachFromProject(recordPath: string, id: string) {
	return inTurn(async () => {
		const list = await storedOf(recordPath)
		const next = list.filter((item) => item.id !== id)
		if (!(await updateTranscriptAttachments(recordPath, next))) throw new Error(`could not save the attachment list: ${recordPath}`)
		const gone = list.find((item) => item.id === id)
		if (gone) await fs.remove(await pathApi.join(projectFolder(recordPath), gone.file)).catch(() => {})
		return changed(next)
	})
}

const pendingFolder = async () => pathApi.join(await pathApi.appLocalDataDir(), 'pending-attachments')

/** The files waiting for the recording that is running; each one's id is its name in the folder. */
export async function listPending(): Promise<StoredAttachment[]> {
	const folder = await pendingFolder()
	if (!(await fs.exists(folder))) return []
	return (await fs.readDir(folder))
		.filter((entry) => entry.isFile && attachmentKind(entry.name))
		.map((entry) => ({ id: entry.name, name: entry.name, file: entry.name, mime: mimeType(entry.name), source: 'device' as const }))
}

export async function stagePending(source: string, name = fileName(source)) {
	await check(source, name)
	await copyInto(await pendingFolder(), source, name)
	return changed(await listPending())
}

export async function removePending(id: string) {
	await fs.remove(await pathApi.join(await pendingFolder(), safeFileName(id))).catch(() => {})
	return changed(await listPending())
}

/** Drops whatever an unsaved recording left waiting, so it cannot join (and be sent with) the next. */
export async function discardPending() {
	for (const item of await listPending()) await removePending(item.id)
}

/** Moves the waiting files into a project that now exists. One that cannot move stays waiting. */
export function adoptPending(recordPath: string) {
	return inTurn(async () => {
		let list = await storedOf(recordPath)
		for (const item of await listPending()) {
			const path = await pathApi.join(await pendingFolder(), item.file)
			try {
				list = await addToProject(recordPath, path, item.name, item.source)
				await fs.remove(path)
			} catch (error) {
				console.warn('could not move an attachment into its project:', item.name, error)
			}
		}
		return list
	})
}

/** The attached files, read for one request; the names of those that cannot go with it. */
export async function readStored(recordPath: string, list: StoredAttachment[], platform: AiPlatform) {
	const files: Attachment[] = []
	const unreadable: string[] = []
	for (const item of list) {
		const kind = attachmentKind(item.file)
		try {
			if (!kind || !canRead(platform, kind)) unreadable.push(item.name)
			else files.push({ ...(await readAttachment(await pathApi.join(projectFolder(recordPath), item.file), kind)), name: item.name })
		} catch (error) {
			console.warn('could not read an attachment:', item.name, error)
			unreadable.push(item.name)
		}
	}
	return { files, unreadable }
}
