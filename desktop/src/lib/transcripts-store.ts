import * as pathApi from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'
import type { Segment, SpeakerNames } from './transcript'
import { parseMeeting, type Meeting } from './calendar'
import { basename, extensionOf, keptStampOf, parentOf, parseStamp, stamp, toFileStem } from './transcript-names'
import { moveToTrash } from './trash'

/**
 * Transcript persistence.
 *
 * The store is *a folder of project folders*: `Documents/DIBE/<name>-<yyyyMMdd-HHmmss>/` holding
 * `transcript.vibe.json` next to a copy of the media it was transcribed from (`audio.<ext>`), so a
 * saved transcript stays playable even after the original file moves or is deleted. With audio
 * processing on, `processed-<id>.wav` is there too: `processedAudioFile`.
 *
 * There is no index and no database — listing scans the store and derives the display name and
 * creation date from the folder name, so the list never has to read (and parse) every transcript.
 * Legacy flat saves (`Documents/DIBE/<name>-<stamp>.vibe.json`) are still listed, read and
 * renamed in place; only new saves use project folders. A deleted project waits in the trash (trash.ts).
 *
 * Every operation here is best-effort: failures are logged and reported as null/empty so a broken
 * disk, a missing folder or a corrupt file can never break the transcription flow.
 */

// DIBE TEST keeps its own folder, so trying a feature never rewrites the real app's transcripts.
export const TRANSCRIPTS_FOLDER = import.meta.env.VITE_DIBE_TEST === '1' ? 'DIBE TEST' : 'DIBE'
export const TRANSCRIPT_EXTENSION = '.vibe.json'
/** Name of the record inside a project folder. */
export const TRANSCRIPT_FILENAME = `transcript${TRANSCRIPT_EXTENSION}`

export const TRANSCRIPT_VERSION = 1

export interface TranscriptRecord {
	version: number
	name: string
	sourcePath: string
	/** ISO 8601 */
	createdAt: string
	language?: string
	modelPath?: string | null
	/** Filename of the media copy inside the project folder, relative to it (e.g. `audio.mp3`). */
	audioFile?: string
	/** The copy after audio processing, beside it: what `segments` were heard in, so what is played with them. */
	processedAudioFile?: string
	segments: Segment[]
	/** Names the user gave the diarized speakers, by zero-based speaker index. */
	speakerNames?: SpeakerNames
	/** Last AI summary of this transcript, when one was made. */
	summary?: string
	/** Questions asked about this transcript and the model's answers, oldest first. */
	thread?: AiThreadEntry[]
	/** The calendar event the recording was made during, when it was matched to one. */
	meeting?: Meeting
	/** Files attached for the AI to read, copied into the project folder. */
	attachments?: StoredAttachment[]
}

/** A new value, or how to make it from the one that is there now, for a change that took a while to arrive. */
export type Change<T> = T | ((current: T) => T)

export function changed<T>(change: Change<T>, current: T): T {
	return typeof change === 'function' ? (change as (current: T) => T)(current) : change
}

/** Kept in step with Android's record. */
export interface StoredAttachment {
	id: string
	/** The name the user knows the file by. */
	name: string
	/** The copy, relative to the project folder: `attachments/<file>`. */
	file: string
	mime: string
	source: 'device' | 'drive'
}

export const ATTACHMENTS_FOLDER = 'attachments'

/** Only a file directly inside the project's attachments folder: a record is a file anyone can edit. */
function parseAttachments(value: unknown): StoredAttachment[] | undefined {
	if (!Array.isArray(value)) return undefined
	const entries = value.filter((entry): entry is StoredAttachment => {
		if (typeof entry !== 'object' || entry === null) return false
		const { id, name, file, mime } = entry as StoredAttachment
		if (![id, name, file, mime].every((field) => typeof field === 'string')) return false
		const [folder, leaf, ...deeper] = file.split(/[\\/]/)
		return folder === ATTACHMENTS_FOLDER && Boolean(leaf) && leaf !== '.' && leaf !== '..' && deeper.length === 0
	})
	return entries.length ? entries : undefined
}

export interface AiThreadEntry {
	question: string
	answer: string
}

function parseThread(value: unknown): AiThreadEntry[] | undefined {
	if (!Array.isArray(value)) return undefined
	const entries = value.filter(
		(entry): entry is AiThreadEntry =>
			typeof entry === 'object' && entry !== null && typeof entry.question === 'string' && typeof entry.answer === 'string',
	)
	return entries.length > 0 ? entries : undefined
}

export interface TranscriptEntry {
	/** absolute path of the .vibe.json file (inside its project folder, for non-legacy saves) */
	path: string
	/** display name, derived from the filename */
	name: string
	/** parsed from the filename stamp; falls back to the epoch when unparsable */
	createdAt: Date
	/** Updated stable media path when returned by renameTranscript. */
	mediaPath?: string
}

export interface SaveTranscriptInput {
	name: string
	sourcePath: string
	/** Custom root for project folders; null/undefined uses Documents/DIBE. */
	projectsPath?: string | null
	/** DIBE-created media is removed only after its project copy and metadata are durable. */
	moveSourceMedia?: boolean
	segments: Segment[]
	language?: string
	modelPath?: string | null
	createdAt?: Date
	meeting?: Meeting
	/** The processed copy the segments were heard in; it moves into the project. */
	processedPath?: string
}

export interface SaveTranscriptResult {
	recordPath: string
	/** Stable playback path: the project media copy when one was made, otherwise the source. */
	mediaPath: string
	/** The project's processed copy, relative to its folder like `processedAudioFile`. */
	processedFile?: string
}

/** What is played beside a transcript: the processed copy in its project, else the media itself. */
export function playedPath({ path, savedPath, processedFile }: { path: string; savedPath?: string; processedFile?: string }): string {
	return savedPath && processedFile ? savedPath.slice(0, -basename(savedPath).length) + processedFile : path
}

/** A project save is a `transcript.vibe.json` inside its own folder; anything else is legacy flat. */
function isProjectRecordPath(path: string) {
	return basename(path) === TRANSCRIPT_FILENAME
}

/** Absolute path of the store folder, created on demand. */
export async function transcriptsFolder(projectsPath?: string | null): Promise<string> {
	const folder = projectsPath || (await pathApi.join(await pathApi.documentDir(), TRANSCRIPTS_FOLDER))
	if (!(await fs.exists(folder))) await fs.mkdir(folder, { recursive: true })
	return folder
}

function isRecord(value: unknown): value is TranscriptRecord {
	if (typeof value !== 'object' || value === null) return false
	const candidate = value as Partial<TranscriptRecord>
	return typeof candidate.name === 'string' && Array.isArray(candidate.segments)
}

/** Only numeric speaker indexes with non-empty names survive; anything else in the file is ignored. */
function parseSpeakerNames(value: unknown): SpeakerNames | undefined {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
	const names: SpeakerNames = {}
	for (const [key, name] of Object.entries(value as Record<string, unknown>)) {
		const speaker = Number(key)
		if (Number.isInteger(speaker) && speaker >= 0 && typeof name === 'string' && name.trim()) names[speaker] = name.trim()
	}
	return Object.keys(names).length ? names : undefined
}

function serialize(record: TranscriptRecord) {
	return JSON.stringify(record, null, '\t')
}

let temporaryFileCounter = 0

/** Publish a complete JSON record without exposing a partially written target. */
async function writeRecordAtomic(target: string, record: TranscriptRecord) {
	temporaryFileCounter += 1
	const temporary = `${target}.tmp-${Date.now()}-${temporaryFileCounter}`
	const backup = `${target}.bak-${Date.now()}-${temporaryFileCounter}`
	await fs.writeTextFile(temporary, serialize(record))
	try {
		try {
			await fs.rename(temporary, target)
			return
		} catch (replaceError) {
			if (!(await fs.exists(target))) throw replaceError
		}

		// Some platforms do not replace an existing file with rename. Keep a rollback copy while
		// swapping it, so a failed second rename never destroys the last durable record.
		await fs.rename(target, backup)
		try {
			await fs.rename(temporary, target)
		} catch (error) {
			try {
				await fs.rename(backup, target)
			} catch (rollbackError) {
				console.error('failed to restore transcript metadata after write failure:', target, rollbackError)
			}
			throw error
		}
		try {
			await fs.remove(backup)
		} catch (error) {
			console.warn('failed to remove transcript metadata backup:', backup, error)
		}
	} finally {
		try {
			if (await fs.exists(temporary)) await fs.remove(temporary)
		} catch {
			/* best-effort temporary cleanup */
		}
	}
}

async function removeFolderBestEffort(folder: string) {
	try {
		await fs.remove(folder, { recursive: true })
	} catch (error) {
		console.warn('failed to clean incomplete transcript project:', folder, error)
	}
}

/** mkdir itself is the reservation: concurrent saves cannot both claim the same candidate. */
async function reserveProjectFolder(root: string, name: string, createdAt: Date) {
	const stem = toFileStem(name)
	const suffix = stamp(createdAt)
	for (let attempt = 1; ; attempt += 1) {
		const folderName = attempt === 1 ? `${stem}-${suffix}` : `${stem}-${attempt}-${suffix}`
		const candidate = await pathApi.join(root, folderName)
		try {
			await fs.mkdir(candidate)
			return candidate
		} catch (error) {
			if (await fs.exists(candidate)) continue
			throw error
		}
	}
}

/**
 * Store the transcribed media next to its record so the project folder stays self-contained.
 * Every source is copied first. DIBE-created staging media is removed only after final metadata is
 * durable; imported media always remains user-owned.
 */
async function copySourceMedia(projectFolder: string, sourcePath: string): Promise<{ audioFile: string; path: string } | undefined> {
	const extension = extensionOf(sourcePath)
	if (!sourcePath || !extension) return undefined
	const audioFile = `audio.${extension}`
	const target = await pathApi.join(projectFolder, audioFile)
	await fs.copyFile(sourcePath, target)
	return { audioFile, path: target }
}

/** Moves the processed copy into the project. Never throws: without it the media itself is played. */
async function takeProcessed(projectFolder: string, processedPath?: string): Promise<string | undefined> {
	if (!processedPath) return undefined
	const file = basename(processedPath)
	try {
		await fs.copyFile(processedPath, await pathApi.join(projectFolder, file))
	} catch (error) {
		console.warn('failed to keep the processed audio:', processedPath, error)
		return undefined
	}
	await fs.remove(processedPath).catch((error) => console.warn('failed to remove the staged processed audio:', processedPath, error))
	return file
}

/**
 * Write one transcript into the store as a project folder holding the record and a copy of its
 * media.
 * @returns durable record/playback paths, or null when saving failed (never throws).
 */

export async function saveTranscript(input: SaveTranscriptInput): Promise<SaveTranscriptResult | null> {
	let projectFolder: string | null = null
	try {
		const createdAt = input.createdAt ?? new Date()
		const folder = await transcriptsFolder(input.projectsPath)
		projectFolder = await reserveProjectFolder(folder, input.name, createdAt)
		const target = await pathApi.join(projectFolder, TRANSCRIPT_FILENAME)
		const baseRecord: TranscriptRecord = {
			version: TRANSCRIPT_VERSION,
			name: input.name,
			sourcePath: input.sourcePath,
			createdAt: createdAt.toISOString(),
			language: input.language,
			modelPath: input.modelPath ?? null,
			segments: input.segments,
			...(input.meeting ? { meeting: input.meeting } : {}),
		}

		let media: { audioFile: string; path: string } | undefined
		try {
			media = await copySourceMedia(projectFolder, input.sourcePath)
		} catch (error) {
			if (input.moveSourceMedia) throw error
			console.warn('failed to copy imported media; saving its external source path:', input.sourcePath, error)
		}
		if (input.moveSourceMedia && !media) throw new Error(`DIBE-created media has no usable extension: ${input.sourcePath}`)

		const processedFile = await takeProcessed(projectFolder, input.processedPath)
		const record: TranscriptRecord = {
			...baseRecord,
			...(media ? { audioFile: media.audioFile } : {}),
			...(processedFile ? { processedAudioFile: processedFile } : {}),
			...(input.moveSourceMedia && media ? { sourcePath: media.path } : {}),
		}
		await writeRecordAtomic(target, record)

		if (input.moveSourceMedia) {
			try {
				await fs.remove(input.sourcePath)
			} catch (error) {
				// The final project is complete; leaving a staged duplicate is safer than hiding it.
				console.warn('failed to remove staged media after publishing its project:', input.sourcePath, error)
			}
		}
		return { recordPath: target, mediaPath: media?.path ?? input.sourcePath, processedFile }
	} catch (error) {
		console.warn('failed to save transcript:', error)
		if (projectFolder) await removeFolderBestEffort(projectFolder)
		return null
	}
}

/**
 * Every saved transcript, newest first: project folders plus legacy flat files. Reads folder and
 * file *names* only — never the records themselves.
 */
export async function listTranscripts(projectsPath?: string | null): Promise<TranscriptEntry[]> {
	try {
		const folder = projectsPath || (await pathApi.join(await pathApi.documentDir(), TRANSCRIPTS_FOLDER))
		if (!(await fs.exists(folder))) return []
		const entries = await fs.readDir(folder)
		const found: TranscriptEntry[] = []
		for (const entry of entries) {
			if (entry.isDirectory) {
				const record = await pathApi.join(folder, entry.name, TRANSCRIPT_FILENAME)
				if (!(await fs.exists(record))) continue
				const { name, createdAt } = parseStamp(entry.name)
				found.push({ path: record, name, createdAt })
				continue
			}
			if (!entry.name.endsWith(TRANSCRIPT_EXTENSION)) continue
			const stem = entry.name.slice(0, -TRANSCRIPT_EXTENSION.length)
			const { name, createdAt } = parseStamp(stem)
			found.push({ path: await pathApi.join(folder, entry.name), name, createdAt })
		}
		return found.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.path.localeCompare(a.path))
	} catch (error) {
		console.warn('failed to list transcripts:', error)
		return []
	}
}

/** Read and validate one transcript. Corrupt or foreign files resolve to null. */
export async function readTranscript(path: string): Promise<TranscriptRecord | null> {
	try {
		const raw = await fs.readTextFile(path)
		const parsed: unknown = JSON.parse(raw)
		if (!isRecord(parsed)) {
			console.warn('skipping malformed transcript:', path)
			return null
		}
		return {
			// Fields this version does not know are kept: every update rewrites the whole record, and
			// without this a newer DIBE's data would be erased by an older one.
			...parsed,
			version: typeof parsed.version === 'number' ? parsed.version : TRANSCRIPT_VERSION,
			name: parsed.name,
			sourcePath: typeof parsed.sourcePath === 'string' ? parsed.sourcePath : '',
			createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date(0).toISOString(),
			language: typeof parsed.language === 'string' ? parsed.language : undefined,
			modelPath: typeof parsed.modelPath === 'string' ? parsed.modelPath : null,
			audioFile: typeof parsed.audioFile === 'string' && parsed.audioFile ? basename(parsed.audioFile) : undefined,
			processedAudioFile: typeof parsed.processedAudioFile === 'string' && parsed.processedAudioFile ? basename(parsed.processedAudioFile) : undefined,
			segments: parsed.segments.filter(
				(segment): segment is Segment => typeof segment === 'object' && segment !== null && typeof (segment as Segment).text === 'string',
			),
			speakerNames: parseSpeakerNames(parsed.speakerNames),
			summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
			thread: parseThread(parsed.thread),
			meeting: parseMeeting(parsed.meeting),
			attachments: parseAttachments(parsed.attachments),
		}
	} catch (error) {
		console.warn('failed to read transcript:', path, error)
		return null
	}
}

/**
 * Absolute path of the media copy stored beside a record, when the project folder still has one.
 * Legacy flat saves (and records whose copy was deleted) resolve to null — the caller falls back to
 * `record.sourcePath`. `file` asks for another of the project's files, the processed copy.
 */
export async function resolveProjectAudio(jsonPath: string, record: TranscriptRecord, file = record.audioFile): Promise<string | null> {
	try {
		if (!file) return null
		const audioPath = await pathApi.join(await pathApi.dirname(jsonPath), file)
		return (await fs.exists(audioPath)) ? audioPath : null
	} catch (error) {
		console.warn('failed to resolve the transcript media copy:', jsonPath, error)
		return null
	}
}

// ponytail: one line for the whole store; one per project if saves ever wait on each other.
let writes: Promise<unknown> = Promise.resolve()
/** One change to the store at a time: a change reads the whole record and writes it back, so two at once lose one. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
	const next = writes.then(work, work)
	writes = next.catch(() => {})
	return next
}

/** Where a rename moved a record, by the path it had. A summary can take minutes and still hold the old one. */
const movedTo = new Map<string, string>()

function currentPath(path: string): string {
	const next = movedTo.get(path)
	return next ? currentPath(next) : path
}

const firstPaths = new Map<string, string>()

/** The path a project had when this session first saw it: what is running for it is known by that, through every rename. */
export const firstPath = (path: string) => firstPaths.get(path) ?? path

/**
 * Changes the given fields of a stored transcript and keeps every other one as it is on disk now.
 * @returns whether the file holds the change (never throws).
 */
function updateRecord(path: string, change: (record: TranscriptRecord) => Partial<TranscriptRecord>): Promise<boolean> {
	return inTurn(async () => {
		const target = currentPath(path)
		try {
			const record = await readTranscript(target)
			if (!record) return false
			await writeRecordAtomic(target, { ...record, ...change(record) })
			return true
		} catch (error) {
			console.warn('failed to update transcript:', target, error)
			return false
		}
	})
}

/** Store edited segments. */
export const updateTranscriptSegments = (path: string, segments: Segment[]) => updateRecord(path, () => ({ segments }))

/**
 * Store a new transcription over the one there is, with the processed copy it was heard in, or none.
 * The copy of the previous one goes: its times and these segments may not agree.
 * @returns the project's processed copy, or null when nothing was written (never throws).
 */
export function updateTranscription(path: string, segments: Segment[], processedPath?: string): Promise<{ processedFile?: string } | null> {
	return inTurn(async () => {
		const target = currentPath(path)
		try {
			const record = await readTranscript(target)
			if (!record) return null
			const folder = await pathApi.dirname(target)
			// A legacy save has no folder of its own to keep it in.
			const processedFile = isProjectRecordPath(target) ? await takeProcessed(folder, processedPath) : undefined
			await writeRecordAtomic(target, { ...record, segments, processedAudioFile: processedFile })
			if (record.processedAudioFile && record.processedAudioFile !== processedFile) {
				await fs
					.remove(await pathApi.join(folder, record.processedAudioFile))
					.catch((error) => console.warn('failed to remove the old processed audio:', target, error))
			}
			return { processedFile }
		} catch (error) {
			console.warn('failed to store the transcription:', target, error)
			return null
		}
	})
}

/** Store the speaker names alongside an already saved transcript. */
export const updateTranscriptSpeakerNames = (path: string, speakerNames: SpeakerNames) => updateRecord(path, () => ({ speakerNames }))

/** Store the question-and-answer thread, or change the stored one, alongside an already saved transcript. */
export const updateTranscriptThread = (path: string, thread: Change<AiThreadEntry[]>) =>
	updateRecord(path, (record) => {
		const next = changed(thread, record.thread ?? [])
		return { thread: next.length > 0 ? next : undefined }
	})

/** Store the list of attached files alongside an already saved transcript. */
export const updateTranscriptAttachments = (path: string, attachments: StoredAttachment[]) =>
	updateRecord(path, () => ({ attachments: attachments.length > 0 ? attachments : undefined }))

const summaryFlags = new Map<string, Promise<boolean>>()

/**
 * Whether a saved transcript has an AI summary. The list is built from names only, so each row asks
 * when it first shows and the answer is kept for the session; saving a summary updates it.
 */
export function hasSummary(path: string): Promise<boolean> {
	let flag = summaryFlags.get(path)
	if (!flag) {
		flag = readTranscript(path).then((record) => Boolean(record?.summary?.trim()))
		summaryFlags.set(path, flag)
	}
	return flag
}

/** Store the AI summary, or change the stored one, alongside an already saved transcript. @returns whether it was written. */
export async function updateTranscriptSummary(path: string, summary: Change<string>): Promise<boolean> {
	let next = ''
	if (!(await updateRecord(path, (record) => ({ summary: (next = changed(summary, record.summary ?? '')) })))) return false
	summaryFlags.set(currentPath(path), Promise.resolve(next.trim().length > 0))
	notifyTranscriptsChanged()
	return true
}

/**
 * Deletes a project's audio and keeps everything else: transcript, summary, thread, speaker names.
 * Only the project's own copy goes; an imported original elsewhere is the user's and is never touched.
 * Nothing in the record points at the deleted file afterwards. @returns whether it was done.
 */
export const deleteProjectAudio = (path: string) => inTurn(() => deleteAudio(currentPath(path)))

async function deleteAudio(path: string): Promise<boolean> {
	try {
		const record = await readTranscript(path)
		const files = [record?.audioFile, record?.processedAudioFile].filter((file) => file !== undefined)
		if (!record || !files.length) return false
		const folder = await pathApi.dirname(path)
		const audioPaths = await Promise.all(files.map((file) => pathApi.join(folder, file)))
		// A DIBE recording's source is the copy itself.
		const sourcePath = audioPaths.includes(record.sourcePath) ? '' : record.sourcePath
		await writeRecordAtomic(path, { ...record, audioFile: undefined, processedAudioFile: undefined, sourcePath })
		// The record goes first: a file it no longer names is only clutter, one it names and lacks is a broken project.
		for (const audioPath of audioPaths) if (await fs.exists(audioPath)) await fs.remove(audioPath)
		return true
	} catch (error) {
		console.warn('failed to delete project audio:', path, error)
		return false
	}
}

/**
 * Fired on `window` whenever the store changed (a save or a delete) so open lists can refresh
 * without the writer having to know about them.
 */
export const TRANSCRIPTS_CHANGED_EVENT = 'vibe:transcripts-changed'

export function notifyTranscriptsChanged() {
	window.dispatchEvent(new CustomEvent(TRANSCRIPTS_CHANGED_EVENT))
}

/** Sent with the path of each project that went to the trash, so that whatever shows it can let go. */
export const TRANSCRIPT_DELETED_EVENT = 'vibe:transcript-deleted'

/** Into the trash of the folder the project sits in: the whole project folder, or a legacy file. */
async function trashTranscript(path: string) {
	const entry = isProjectRecordPath(path) ? parentOf(path) : path
	const moved = await moveToTrash(path, parentOf(entry) || (await transcriptsFolder()))
	if (moved) window.dispatchEvent(new CustomEvent(TRANSCRIPT_DELETED_EVENT, { detail: path }))
	return moved
}

/** Move one transcript to the trash, where it waits a day (see trash.ts). Returns whether it left Recents. */
export async function deleteTranscript(path: string): Promise<boolean> {
	const moved = await trashTranscript(path)
	if (moved) notifyTranscriptsChanged()
	return moved
}

/**
 * Remove every saved transcript in the projects folder. The folder itself stays — only what DIBE
 * put there goes, so anything else the user keeps alongside it survives.
 * @returns how many were deleted and how many resisted.
 */
export async function deleteAllTranscripts(projectsPath?: string | null): Promise<{ deleted: number; failed: number }> {
	const entries = await listTranscripts(projectsPath)
	let deleted = 0
	for (const entry of entries) {
		// One change event for the lot, sent by the caller.
		if (await trashTranscript(entry.path)) deleted++
	}
	return { deleted, failed: entries.length - deleted }
}

/**
 * Rename a stored transcript: updates the record's `name` and moves the project folder (legacy: the
 * file) to one carrying the new name while keeping the original timestamp stamp.
 * @returns the new entry, or null on failure (never throws).
 */
export function renameTranscript(path: string, newName: string): Promise<TranscriptEntry | null> {
	return inTurn(async () => {
		const from = currentPath(path)
		const renamed = await rename(from, newName)
		if (renamed && renamed.path !== from) {
			movedTo.delete(renamed.path) // Renamed back to a name it had: that path is a real one again.
			movedTo.set(from, renamed.path)
			firstPaths.set(renamed.path, firstPath(from))
		}
		return renamed
	})
}

async function rename(path: string, newName: string): Promise<TranscriptEntry | null> {
	try {
		const record = await readTranscript(path)
		if (!record) return null
		const stem = toFileStem(newName)

		if (isProjectRecordPath(path)) {
			const projectFolder = await pathApi.dirname(path)
			const oldFolderName = basename(projectFolder)
			const keptStamp = keptStampOf(oldFolderName)
			const root = parentOf(projectFolder) || (await transcriptsFolder())
			let renamedFolder = projectFolder
			let folderName = oldFolderName

			if (`${stem}${keptStamp}` !== oldFolderName) {
				for (let attempt = 1; ; attempt += 1) {
					folderName = `${stem}${attempt === 1 ? '' : `-${attempt}`}${keptStamp}`
					const candidate = await pathApi.join(root, folderName)
					if (await fs.exists(candidate)) continue
					try {
						await fs.rename(projectFolder, candidate)
						renamedFolder = candidate
						break
					} catch (error) {
						if (await fs.exists(candidate)) continue
						throw error
					}
				}
			}

			const target = await pathApi.join(renamedFolder, TRANSCRIPT_FILENAME)
			let sourcePath = record.sourcePath
			if (record.audioFile) {
				const oldAudioPath = await pathApi.join(projectFolder, record.audioFile)
				if (record.sourcePath === oldAudioPath) sourcePath = await pathApi.join(renamedFolder, record.audioFile)
			}
			try {
				await writeRecordAtomic(target, { ...record, name: stem, sourcePath })
			} catch (error) {
				if (renamedFolder !== projectFolder) {
					try {
						await fs.rename(renamedFolder, projectFolder)
					} catch (rollbackError) {
						console.error('failed to roll back transcript project rename:', renamedFolder, rollbackError)
					}
				}
				throw error
			}
			return {
				path: target,
				name: stem,
				createdAt: parseStamp(folderName).createdAt,
				mediaPath: record.audioFile ? await pathApi.join(renamedFolder, record.audioFile) : record.sourcePath,
			}
		}

		const filename = basename(path)
		const oldStem = filename.slice(0, -TRANSCRIPT_EXTENSION.length)
		const keptStamp = keptStampOf(oldStem)
		const folder = parentOf(path) || (await transcriptsFolder())
		let target = path
		if (`${stem}${keptStamp}${TRANSCRIPT_EXTENSION}` !== filename) {
			for (let attempt = 1; ; attempt += 1) {
				const candidate = await pathApi.join(folder, `${stem}${attempt === 1 ? '' : `-${attempt}`}${keptStamp}${TRANSCRIPT_EXTENSION}`)
				if (await fs.exists(candidate)) continue
				target = candidate
				break
			}
		}
		await writeRecordAtomic(target, { ...record, name: stem })
		if (target === path) return { path, name: stem, createdAt: parseStamp(oldStem).createdAt, mediaPath: record.sourcePath }
		await fs.remove(path)
		return { path: target, name: stem, createdAt: parseStamp(target.slice(0, -TRANSCRIPT_EXTENSION.length)).createdAt, mediaPath: record.sourcePath }
	} catch (error) {
		console.warn('failed to rename transcript:', path, error)
		return null
	}
}

/** Rename from a list: a project open in the session renames through its job, so the job follows the new path. */
export async function renameEntry(
	queue: { jobs: { id: string; savedPath?: string }[]; renameJob: (jobId: string, name: string) => Promise<boolean> },
	path: string,
	newName: string,
): Promise<boolean> {
	const job = queue.jobs.find((candidate) => candidate.savedPath === path)
	return job ? queue.renameJob(job.id, newName) : Boolean(await renameTranscript(path, newName))
}
