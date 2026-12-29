import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({
	files: new Map<string, string | Uint8Array>(),
	directories: new Set<string>(),
	failCopies: false,
	failWrites: 0,
}))

vi.mock('@tauri-apps/api/path', async () => {
	const path = await import('node:path')
	return {
		documentDir: async () => '/documents',
		join: async (...parts: string[]) => path.posix.join(...parts),
		dirname: async (value: string) => path.posix.dirname(value),
		basename: async (value: string) => path.posix.basename(value),
	}
})

vi.mock('@tauri-apps/plugin-fs', () => ({
	exists: async (path: string) => disk.files.has(path) || disk.directories.has(path),
	mkdir: async (path: string, options?: { recursive?: boolean }) => {
		if (disk.directories.has(path) && !options?.recursive) throw new Error(`exists: ${path}`)
		disk.directories.add(path)
	},
	writeTextFile: async (path: string, value: string) => {
		if (disk.failWrites > 0) {
			disk.failWrites -= 1
			throw new Error('disk full')
		}
		disk.files.set(path, value)
	},
	readTextFile: async (path: string) => {
		const value = disk.files.get(path)
		if (typeof value !== 'string') throw new Error(`not text: ${path}`)
		return value
	},
	copyFile: async (source: string, target: string) => {
		if (disk.failCopies) throw new Error('copy failed')
		const value = disk.files.get(source)
		if (value === undefined) throw new Error(`missing: ${source}`)
		disk.files.set(target, value)
	},
	rename: async (source: string, target: string) => {
		if (disk.directories.has(source)) {
			if (disk.directories.has(target)) throw new Error(`exists: ${target}`)
			disk.directories.delete(source)
			disk.directories.add(target)
			for (const directory of [...disk.directories]) {
				if (!directory.startsWith(`${source}/`)) continue
				disk.directories.delete(directory)
				disk.directories.add(`${target}${directory.slice(source.length)}`)
			}
			for (const [path, value] of [...disk.files]) {
				if (!path.startsWith(`${source}/`)) continue
				disk.files.delete(path)
				disk.files.set(`${target}${path.slice(source.length)}`, value)
			}
			return
		}
		const value = disk.files.get(source)
		if (value === undefined) throw new Error(`missing: ${source}`)
		disk.files.set(target, value)
		disk.files.delete(source)
	},
	remove: async (path: string, options?: { recursive?: boolean }) => {
		disk.files.delete(path)
		if (options?.recursive) {
			for (const file of [...disk.files.keys()]) if (file.startsWith(`${path}/`)) disk.files.delete(file)
			for (const directory of [...disk.directories]) if (directory === path || directory.startsWith(`${path}/`)) disk.directories.delete(directory)
		}
	},
	readDir: async (folder: string) => {
		const names = new Map<string, boolean>()
		for (const path of [...disk.files.keys(), ...disk.directories]) {
			if (!path.startsWith(`${folder}/`)) continue
			const [name, ...deeper] = path.slice(folder.length + 1).split('/')
			names.set(name, names.get(name) || deeper.length > 0 || disk.directories.has(path))
		}
		return [...names].map(([name, isDirectory]) => ({ name, isDirectory, isFile: !isDirectory, isSymlink: false }))
	},
}))

import { deleteFromTrash, listTrash, moveToTrash, restoreFromTrash, TRASH_TTL_MS } from './trash'
import {
	deleteProjectAudio,
	deleteAllTranscripts,
	deleteTranscript,
	firstPath,
	listTranscripts,
	playedPath,
	readTranscript,
	renameEntry,
	renameTranscript,
	resolveProjectAudio,
	saveTranscript,
	TRANSCRIPT_DELETED_EVENT,
	updateTranscription,
	updateTranscriptSegments,
	updateTranscriptSpeakerNames,
	updateTranscriptSummary,
	updateTranscriptThread,
} from './transcripts-store'

// The store announces changes on window; this suite runs in node.
vi.stubGlobal('window', new EventTarget())

const createdAt = new Date(2026, 7, 26, 10, 20, 30)
const segments = [{ start: 0, stop: 100, text: 'Hello' }]

beforeEach(() => {
	disk.files.clear()
	disk.directories.clear()
	disk.failCopies = false
	disk.failWrites = 0
})

describe('project media ownership', () => {
	it('persists an untranscribed recording as a playable empty project', async () => {
		disk.files.set('/temp/meeting.wav', new Uint8Array([1, 2, 3]))

		const saved = await saveTranscript({
			name: 'Record-meeting',
			sourcePath: '/temp/meeting.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments: [],
		})

		const record = await readTranscript(saved!.recordPath)
		expect(record?.segments).toEqual([])
		expect(record?.sourcePath).toBe(saved?.mediaPath)
		expect(disk.files.has(saved!.mediaPath)).toBe(true)
		expect(disk.files.has('/temp/meeting.wav')).toBe(false)
	})

	it('moves Vibe-created media into the selected projects folder', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1, 2, 3]))

		const recordPath = await saveTranscript({
			name: 'Record-capture',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})

		expect(recordPath?.recordPath).toBe('/media/projects/Record-capture-20260826-102030/transcript.vibe.json')
		expect(recordPath?.mediaPath).toBe('/media/projects/Record-capture-20260826-102030/audio.wav')
		expect(disk.files.has('/temp/capture.wav')).toBe(false)
		const record = await readTranscript(recordPath!.recordPath)
		const audioPath = record && (await resolveProjectAudio(recordPath!.recordPath, record))
		expect(audioPath).toBe('/media/projects/Record-capture-20260826-102030/audio.wav')
		expect(record?.sourcePath).toBe(audioPath)
	})

	it('copies imported media and leaves the user-owned source untouched', async () => {
		disk.files.set('/user/interview.m4a', new Uint8Array([4, 5, 6]))

		const recordPath = await saveTranscript({
			name: 'File-interview',
			sourcePath: '/user/interview.m4a',
			projectsPath: '/media/projects',
			createdAt,
			segments,
		})

		expect(disk.files.has('/user/interview.m4a')).toBe(true)
		const record = await readTranscript(recordPath!.recordPath)
		expect(record?.sourcePath).toBe('/user/interview.m4a')
		expect(await resolveProjectAudio(recordPath!.recordPath, record!)).toBe('/media/projects/File-interview-20260826-102030/audio.m4a')
	})

	it('keeps staged media and removes the incomplete project when its copy fails', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		disk.failCopies = true

		const saved = await saveTranscript({
			name: 'Record-capture',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})

		expect(saved).toBeNull()
		expect(disk.files.has('/temp/capture.wav')).toBe(true)
		expect(disk.directories.has('/media/projects/Record-capture-20260826-102030')).toBe(false)
	})

	it('keeps staged media when final metadata cannot be written', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		disk.failWrites = 1

		const saved = await saveTranscript({
			name: 'Record-capture',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})

		expect(saved).toBeNull()
		expect(disk.files.has('/temp/capture.wav')).toBe(true)
	})

	it('saves imported metadata against the external source when copying fails', async () => {
		disk.files.set('/user/interview.m4a', new Uint8Array([1]))
		disk.failCopies = true

		const saved = await saveTranscript({
			name: 'File-interview',
			sourcePath: '/user/interview.m4a',
			projectsPath: '/media/projects',
			createdAt,
			segments,
		})

		expect(saved?.mediaPath).toBe('/user/interview.m4a')
		expect((await readTranscript(saved!.recordPath))?.sourcePath).toBe('/user/interview.m4a')
	})

	it('atomically reserves distinct folders for concurrent same-second saves', async () => {
		disk.files.set('/user/one.wav', new Uint8Array([1]))
		disk.files.set('/user/two.wav', new Uint8Array([2]))
		const input = { name: 'Meeting', projectsPath: '/media/projects', createdAt, segments }

		const [first, second] = await Promise.all([
			saveTranscript({ ...input, sourcePath: '/user/one.wav' }),
			saveTranscript({ ...input, sourcePath: '/user/two.wav' }),
		])

		expect(first?.recordPath).not.toBe(second?.recordPath)
		expect(new Set([first?.recordPath, second?.recordPath])).toEqual(
			new Set(['/media/projects/Meeting-20260826-102030/transcript.vibe.json', '/media/projects/Meeting-2-20260826-102030/transcript.vibe.json']),
		)
	})

	it('renames project media paths and avoids an occupied target', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		const saved = await saveTranscript({
			name: 'Original',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})
		disk.directories.add('/media/projects/Renamed-20260826-102030')

		const renamed = await renameTranscript(saved!.recordPath, 'Renamed')
		const record = await readTranscript(renamed!.path)

		expect(renamed?.path).toBe('/media/projects/Renamed-2-20260826-102030/transcript.vibe.json')
		expect(record?.sourcePath).toBe('/media/projects/Renamed-2-20260826-102030/audio.wav')
		expect(renamed?.mediaPath).toBe(record?.sourcePath)
	})

	it('rolls the project folder back when renamed metadata cannot be written', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		const saved = await saveTranscript({
			name: 'Original',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})
		disk.failWrites = 1

		expect(await renameTranscript(saved!.recordPath, 'Broken')).toBeNull()
		expect(await readTranscript(saved!.recordPath)).not.toBeNull()
		expect(disk.directories.has('/media/projects/Broken-20260826-102030')).toBe(false)
	})
})

describe('the processed copy of the audio', () => {
	const project = '/media/projects/Record-meeting-20260826-102030'
	const files = () => [...disk.files.keys()].filter((path) => path.startsWith('/')).sort()

	async function save(processedPath?: string, name = 'Record-meeting') {
		disk.files.set('/temp/meeting.wav', 'as recorded')
		if (processedPath) disk.files.set(processedPath, 'processed')
		return (await saveTranscript({
			name,
			sourcePath: '/temp/meeting.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
			processedPath,
		}))!
	}

	it('is saved beside the recording and is the one that is played', async () => {
		const saved = await save('/temp/processed-1.wav')
		const record = (await readTranscript(saved.recordPath))!
		const played = playedPath({ path: saved.mediaPath, savedPath: saved.recordPath, processedFile: record.processedAudioFile })

		expect(saved.processedFile).toBe(record.processedAudioFile)
		expect(disk.files.get(played)).toBe('processed')
		expect(disk.files.get(saved.mediaPath)).toBe('as recorded')
		expect(files()).toEqual([saved.mediaPath, played, saved.recordPath].sort())
	})

	it('follows the project when it is renamed', async () => {
		// The store remembers renames for the session, so the other tests' project keeps its name.
		const saved = await save('/temp/processed-1.wav', 'Record-renamed')
		const renamed = (await renameTranscript(saved.recordPath, 'Budget'))!

		expect(disk.files.get(playedPath({ path: renamed.mediaPath!, savedPath: renamed.path, processedFile: saved.processedFile }))).toBe('processed')
	})

	it('is replaced by the next transcription, and goes when that one had none', async () => {
		const saved = await save('/temp/processed-1.wav')
		const fresh = [{ start: 0, stop: 50, text: 'Again' }]
		disk.files.set('/temp/processed-2.wav', 'processed again')

		const second = (await updateTranscription(saved.recordPath, fresh, '/temp/processed-2.wav'))!
		expect(await readTranscript(saved.recordPath)).toMatchObject({ segments: fresh, processedAudioFile: second.processedFile })
		expect(disk.files.get(`${project}/${second.processedFile}`)).toBe('processed again')
		expect(files()).toHaveLength(3)

		expect(await updateTranscription(saved.recordPath, fresh)).toEqual({ processedFile: undefined })
		expect(files()).toEqual([saved.mediaPath, saved.recordPath].sort())
	})

	it('that cannot be copied costs the project nothing', async () => {
		const saved = await save()

		expect(await updateTranscription(saved.recordPath, segments, '/temp/gone.wav')).toEqual({ processedFile: undefined })
		expect((await readTranscript(saved.recordPath))?.segments).toEqual(segments)
	})

	it('goes with the recording when only the audio is deleted', async () => {
		const saved = await save('/temp/processed-1.wav')

		expect(await deleteProjectAudio(saved.recordPath)).toBe(true)
		expect(files()).toEqual([saved.recordPath])
		expect((await readTranscript(saved.recordPath))?.processedAudioFile).toBeUndefined()
	})

	it('is not looked for outside the project', () => {
		expect(playedPath({ path: 'C:\\a\\audio.wav', savedPath: 'C:\\p\\transcript.vibe.json', processedFile: 'processed-1.wav' })).toBe(
			'C:\\p\\processed-1.wav',
		)
		expect(playedPath({ path: '/a/talk.mp3', processedFile: undefined })).toBe('/a/talk.mp3')
	})
})

describe('deleteProjectAudio', () => {
	it('deletes a recording and keeps its transcript and summary', async () => {
		disk.files.set('/temp/meeting.wav', new Uint8Array([1, 2, 3]))
		const saved = await saveTranscript({
			name: 'Record-meeting',
			sourcePath: '/temp/meeting.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})
		await updateTranscriptSummary(saved!.recordPath, 'סיכום')

		expect(await deleteProjectAudio(saved!.recordPath)).toBe(true)

		expect(disk.files.has(saved!.mediaPath)).toBe(false)
		const record = await readTranscript(saved!.recordPath)
		expect(record?.segments).toEqual(segments)
		expect(record?.summary).toBe('סיכום')
		// Nothing points at the deleted file any more.
		expect(record?.audioFile).toBeUndefined()
		expect(record?.sourcePath).toBe('')
		expect(await resolveProjectAudio(saved!.recordPath, record!)).toBeNull()
	})

	it('deletes only the project copy of an imported file, never the original', async () => {
		disk.files.set('/user/interview.m4a', new Uint8Array([4, 5, 6]))
		const saved = await saveTranscript({ name: 'File-interview', sourcePath: '/user/interview.m4a', projectsPath: '/media/projects', createdAt, segments })

		expect(await deleteProjectAudio(saved!.recordPath)).toBe(true)

		expect(disk.files.has(saved!.mediaPath)).toBe(false)
		expect(disk.files.has('/user/interview.m4a')).toBe(true)
		expect((await readTranscript(saved!.recordPath))?.sourcePath).toBe('/user/interview.m4a')
	})
})

describe('trash', () => {
	it('says which project left, whether one was deleted or all of them', async () => {
		const save = (name: string) => saveTranscript({ name, sourcePath: '', projectsPath: '/media/projects', createdAt, segments })
		const [one, two] = [await save('One'), await save('Two')]
		const left: string[] = []
		const listen = (event: Event) => left.push((event as CustomEvent<string>).detail)
		window.addEventListener(TRANSCRIPT_DELETED_EVENT, listen)

		await deleteTranscript(one!.recordPath)
		await deleteAllTranscripts('/media/projects')
		window.removeEventListener(TRANSCRIPT_DELETED_EVENT, listen)

		expect(left).toEqual([one!.recordPath, two!.recordPath])
	})

	const root = '/media/projects'
	const deletedAt = new Date(2026, 7, 27, 9, 0, 0).getTime()

	async function saveProject(name = 'Meeting') {
		disk.files.set('/user/meeting.wav', new Uint8Array([1]))
		const saved = await saveTranscript({ name, sourcePath: '/user/meeting.wav', projectsPath: root, createdAt, segments })
		return saved!.recordPath
	}

	it('moves a deleted project out of Recents and into the trash', async () => {
		const recordPath = await saveProject()

		expect(await deleteTranscript(recordPath)).toBe(true)

		expect(await listTranscripts(root)).toEqual([])
		const [entry, ...rest] = await listTrash(root)
		expect(rest).toEqual([])
		expect(entry.name).toBe('Meeting')
		expect(entry.createdAt).toEqual(createdAt)
		expect(disk.files.has(`${entry.path}/audio.wav`)).toBe(true)
	})

	it('restores a project to the path it had', async () => {
		const recordPath = await saveProject()
		await moveToTrash(recordPath, root, deletedAt)
		const [entry] = await listTrash(root, deletedAt)

		expect(await restoreFromTrash(entry.path, root)).toBe(true)

		expect((await listTranscripts(root)).map((recent) => recent.path)).toEqual([recordPath])
		expect(await readTranscript(recordPath)).not.toBeNull()
		expect(await listTrash(root, deletedAt)).toEqual([])
	})

	it('trashes and restores a legacy flat save', async () => {
		const legacy = `${root}/Old-20260826-102030.vibe.json`
		disk.directories.add(root)
		disk.files.set(legacy, JSON.stringify({ name: 'Old', segments }))

		expect(await moveToTrash(legacy, root, deletedAt)).toBe(true)
		const [entry] = await listTrash(root, deletedAt)
		expect(entry.name).toBe('Old')
		expect(await listTranscripts(root)).toEqual([])

		expect(await restoreFromTrash(entry.path, root)).toBe(true)
		expect(disk.files.has(legacy)).toBe(true)
	})

	it('refuses to restore over a project that took the name', async () => {
		const recordPath = await saveProject()
		await moveToTrash(recordPath, root, deletedAt)
		await saveProject()
		const [entry] = await listTrash(root, deletedAt)

		expect(await restoreFromTrash(entry.path, root)).toBe(false)
		expect(await listTrash(root, deletedAt)).toHaveLength(1)
	})

	it('keeps a deletion for 24 hours and purges it after', async () => {
		await moveToTrash(await saveProject(), root, deletedAt)

		expect(await listTrash(root, deletedAt + TRASH_TTL_MS - 1)).toHaveLength(1)
		expect(await listTrash(root, deletedAt + TRASH_TTL_MS)).toEqual([])
		expect([...disk.files.keys()].some((path) => path.includes('/Trash/'))).toBe(false)
	})

	it('deletes one entry now', async () => {
		await moveToTrash(await saveProject(), root, deletedAt)
		const [entry] = await listTrash(root, deletedAt)

		expect(await deleteFromTrash(entry.path)).toBe(true)
		expect(await listTrash(root, deletedAt)).toEqual([])
	})
})

describe('renameEntry', () => {
	it('renames an open project through its job so the job keeps the new path', async () => {
		const renameJob = vi.fn(async () => true)
		const queue = { jobs: [{ id: 'job-1', savedPath: '/media/projects/A-20260826-102030/transcript.vibe.json' }], renameJob }

		expect(await renameEntry(queue, '/media/projects/A-20260826-102030/transcript.vibe.json', 'B')).toBe(true)
		expect(renameJob).toHaveBeenCalledWith('job-1', 'B')
	})

	it('renames a project nobody has open in the store', async () => {
		disk.files.set('/user/meeting.wav', new Uint8Array([1]))
		const saved = await saveTranscript({ name: 'A', sourcePath: '/user/meeting.wav', projectsPath: '/media/projects', createdAt, segments })
		const renameJob = vi.fn(async () => true)

		expect(await renameEntry({ jobs: [], renameJob }, saved!.recordPath, 'B')).toBe(true)
		expect(renameJob).not.toHaveBeenCalled()
		expect(disk.files.has('/media/projects/B-20260826-102030/transcript.vibe.json')).toBe(true)
	})
})

describe('several changes to one project at once', () => {
	/** A saved project's record path. */
	async function project() {
		disk.directories.add('/documents/DIBE')
		disk.files.set('/temp/talk.wav', new Uint8Array([1]))
		const saved = await saveTranscript({ name: 'Talk', sourcePath: '/temp/talk.wav', segments, createdAt })
		return saved!.recordPath
	}

	it('keeps them all: each one rewrites the whole file', async () => {
		const path = await project()
		const edited = [{ start: 0, stop: 100, text: 'Hello there' }]

		await Promise.all([
			updateTranscriptSegments(path, edited),
			updateTranscriptSummary(path, 'A summary'),
			updateTranscriptSpeakerNames(path, { 0: 'Dana' }),
			updateTranscriptThread(path, [{ question: 'Who?', answer: 'Dana' }]),
		])

		expect(await readTranscript(path)).toMatchObject({
			segments: edited,
			summary: 'A summary',
			speakerNames: { 0: 'Dana' },
			thread: [{ question: 'Who?', answer: 'Dana' }],
		})
	})

	it('changes the summary that is stored now, not the one the caller saw', async () => {
		const path = await project()
		await updateTranscriptSummary(path, 'Newer')

		await updateTranscriptSummary(path, (current) => `${current}\n+ chart`)

		expect((await readTranscript(path))?.summary).toBe('Newer\n+ chart')
	})

	it('finds the project after a rename moved its folder', async () => {
		const path = await project()
		const first = await renameTranscript(path, 'Cardiology')
		const second = await renameTranscript(first!.path, 'Heart')

		expect(await updateTranscriptSummary(path, 'Written under the first name')).toBe(true)
		expect((await readTranscript(second!.path))?.summary).toBe('Written under the first name')

		// What runs under the first path is still recognised under the last one.
		expect(firstPath(second!.path)).toBe(path)

		// Renamed back: the old path is the real one again.
		const back = await renameTranscript(second!.path, 'Talk')
		expect(back!.path).toBe(path)
		expect(await updateTranscriptSummary(second!.path, 'Still found')).toBe(true)
		expect((await readTranscript(path))?.summary).toBe('Still found')
	})
})
