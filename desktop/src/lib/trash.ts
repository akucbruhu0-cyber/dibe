import * as pathApi from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'
import { basename, parseStamp } from './transcript-names'
import { notifyTranscriptsChanged, TRANSCRIPT_EXTENSION, TRANSCRIPT_FILENAME } from './transcripts-store'

/**
 * Deleted projects wait a day in `<projects folder>/Trash` before they are gone for good. Each entry
 * keeps its folder (or legacy file) as it was, renamed `<deletedAtMillis>__<original name>`, so a
 * restore is one move back and Recents never sees it: the trash folder holds no record of its own.
 * Kept in step with Android's TranscriptStore.
 */

export const TRASH_FOLDER = 'Trash'
export const TRASH_TTL_MS = 24 * 60 * 60 * 1000

export interface TrashEntry {
	/** The entry inside the trash: a project folder, or a legacy `.vibe.json` file. */
	path: string
	name: string
	createdAt: Date
	deletedAt: Date
}

const entryPattern = /^(\d+)__(.+)$/

function parseEntry(entryName: string) {
	const match = entryName.match(entryPattern)
	if (!match) return null
	return { deletedAt: Number(match[1]), original: match[2] }
}

/** Move a project (by its record path) into the trash. @returns whether it moved (never throws). */
export async function moveToTrash(recordPath: string, root: string, now = Date.now()): Promise<boolean> {
	try {
		const source = basename(recordPath) === TRANSCRIPT_FILENAME ? await pathApi.dirname(recordPath) : recordPath
		const trash = await pathApi.join(root, TRASH_FOLDER)
		if (!(await fs.exists(trash))) await fs.mkdir(trash, { recursive: true })
		await fs.rename(source, await pathApi.join(trash, `${now}__${basename(source)}`))
		return true
	} catch (error) {
		console.warn('failed to move transcript to the trash:', recordPath, error)
		return false
	}
}

async function readTrash(root: string) {
	const trash = await pathApi.join(root, TRASH_FOLDER)
	if (!(await fs.exists(trash))) return []
	const found: { path: string; deletedAt: number; original: string }[] = []
	for (const entry of await fs.readDir(trash)) {
		const parsed = parseEntry(entry.name)
		if (parsed) found.push({ path: await pathApi.join(trash, entry.name), ...parsed })
	}
	return found
}

/** Delete for good everything that has been in the trash for a day. Never throws. */
export async function purgeTrash(root: string, now = Date.now()): Promise<void> {
	try {
		for (const entry of await readTrash(root)) {
			if (now - entry.deletedAt >= TRASH_TTL_MS) await deleteFromTrash(entry.path)
		}
	} catch (error) {
		console.warn('failed to purge the trash:', root, error)
	}
}

/** What is in the trash, last deleted first; anything past its day is purged first. */
export async function listTrash(root: string, now = Date.now()): Promise<TrashEntry[]> {
	await purgeTrash(root, now)
	try {
		return (await readTrash(root))
			.map(({ path, deletedAt, original }) => {
				const stem = original.endsWith(TRANSCRIPT_EXTENSION) ? original.slice(0, -TRANSCRIPT_EXTENSION.length) : original
				return { path, ...parseStamp(stem), deletedAt: new Date(deletedAt) }
			})
			.sort((a, b) => b.deletedAt.getTime() - a.deletedAt.getTime())
	} catch (error) {
		console.warn('failed to list the trash:', root, error)
		return []
	}
}

/** Put an entry back under its original name. @returns false when that name is taken again. */
export async function restoreFromTrash(path: string, root: string): Promise<boolean> {
	try {
		const parsed = parseEntry(basename(path))
		if (!parsed) return false
		const target = await pathApi.join(root, parsed.original)
		if (await fs.exists(target)) return false
		await fs.rename(path, target)
		notifyTranscriptsChanged()
		return true
	} catch (error) {
		console.warn('failed to restore transcript from the trash:', path, error)
		return false
	}
}

/** Delete one trash entry for good. @returns whether it is gone (never throws). */
export async function deleteFromTrash(path: string): Promise<boolean> {
	try {
		await fs.remove(path, { recursive: true })
		return true
	} catch (error) {
		console.warn('failed to delete from the trash:', path, error)
		return false
	}
}
