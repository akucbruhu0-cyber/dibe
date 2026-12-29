import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adoptPending, attachToProject, detachFromProject, discardPending, listPending, readStored, removePending, safeFileName, stagePending } from './attachment-store'
import { readTranscript, updateTranscriptSummary } from './transcripts-store'

const disk = vi.hoisted(() => new Map<string, string>())

vi.mock('@tauri-apps/api/path', async () => {
	const path = await import('node:path')
	return { documentDir: async () => '/documents', appLocalDataDir: async () => '/app', join: async (...parts: string[]) => path.posix.join(...parts) }
})
// Directories are implied by the files under them: enough for copies, moves and listings.
vi.mock('@tauri-apps/plugin-fs', () => {
	const read = (path: string) => {
		const value = disk.get(path)
		if (value === undefined) throw new Error(`missing: ${path}`)
		return value
	}
	return {
		exists: async (path: string) => disk.has(path) || [...disk.keys()].some((key) => key.startsWith(`${path}/`)),
		mkdir: async () => {},
		stat: async (path: string) => ({ size: read(path).length }),
		readTextFile: async (path: string) => read(path),
		readFile: async (path: string) => new TextEncoder().encode(read(path)),
		writeTextFile: async (path: string, value: string) => void disk.set(path, value),
		copyFile: async (from: string, to: string) => void disk.set(to, read(from)),
		rename: async (from: string, to: string) => {
			disk.set(to, read(from))
			disk.delete(from)
		},
		remove: async (path: string) => void disk.delete(path),
		readDir: async (folder: string) =>
			[...disk.keys()].filter((key) => key.startsWith(`${folder}/`)).map((key) => ({ name: key.slice(folder.length + 1), isFile: true })),
	}
})

// The store announces changes on window; this suite runs in node.
vi.stubGlobal('window', new EventTarget())

const RECORD = '/documents/DIBE/lesson/transcript.vibe.json'
const saved = (extra: object = {}) => JSON.stringify({ version: 1, name: 'lesson', segments: [], ...extra })

beforeEach(() => {
	disk.clear()
	disk.set(RECORD, saved())
	disk.set('/downloads/slides.txt', 'slide one')
	disk.set('/other/slides.txt', 'another deck')
})

describe('safeFileName', () => {
	it('keeps a name inside its folder', () => {
		expect(safeFileName('../../etc/passwd')).toBe('passwd')
		expect(safeFileName('..\\..\\boot.ini')).toBe('boot.ini')
		expect(safeFileName('.hidden')).toBe('hidden')
		expect(safeFileName('שיעור 4: מבוא.pdf')).toBe('שיעור 4_ מבוא.pdf')
		expect(safeFileName('a\u0000b\n.txt')).toBe('ab.txt')
		expect(safeFileName('..')).toBe('file')
		const long = safeFileName(`${'x'.repeat(300)}.pdf`)
		expect(long.length).toBeLessThanOrEqual(120)
		expect(long.endsWith('.pdf')).toBe(true)
	})
})

describe('project attachments', () => {
	it('copies a file into the project and records it, keeping two of one name apart', async () => {
		await attachToProject(RECORD, '/downloads/slides.txt')
		const list = await attachToProject(RECORD, '/other/slides.txt')

		expect(list.map((item) => item.file)).toEqual(['attachments/slides.txt', 'attachments/slides (2).txt'])
		expect(list[0]).toMatchObject({ name: 'slides.txt', mime: 'text/plain', source: 'device' })
		expect(disk.get('/documents/DIBE/lesson/attachments/slides (2).txt')).toBe('another deck')
		expect((await readTranscript(RECORD))?.attachments).toEqual(list)
	})

	it('survives a later change to the record, with fields this version does not know', async () => {
		disk.set(RECORD, saved({ addedByANewerDibe: { keep: true } }))
		await attachToProject(RECORD, '/downloads/slides.txt')

		await updateTranscriptSummary(RECORD, 'סיכום')

		const record = JSON.parse(disk.get(RECORD)!)
		expect(record.attachments).toHaveLength(1)
		expect(record.addedByANewerDibe).toEqual({ keep: true })
	})

	it('ignores an entry that points outside the project', async () => {
		const outside = { id: '1', name: 'x', mime: 'text/plain', source: 'device' }
		disk.set(RECORD, saved({ attachments: [{ ...outside, file: '../../secret.txt' }, { ...outside, file: 'attachments/../secret.txt' }, { ...outside, file: '/etc/passwd' }] }))

		expect((await readTranscript(RECORD))?.attachments).toBeUndefined()
	})

	it('deletes only its own copy', async () => {
		const [item] = await attachToProject(RECORD, '/downloads/slides.txt')

		expect(await detachFromProject(RECORD, item.id)).toEqual([])
		expect(disk.has('/documents/DIBE/lesson/attachments/slides.txt')).toBe(false)
		expect(disk.has('/downloads/slides.txt')).toBe(true)
		expect((await readTranscript(RECORD))?.attachments).toBeUndefined()
	})

	it('reads the files for a request, and names the ones it cannot send', async () => {
		disk.set('/downloads/page.pdf', '%PDF')
		await attachToProject(RECORD, '/downloads/slides.txt')
		const list = await attachToProject(RECORD, '/downloads/page.pdf')
		disk.delete('/documents/DIBE/lesson/attachments/slides.txt')

		const result = await readStored(RECORD, list, 'ollama')

		expect(result.files).toEqual([])
		expect(result.unreadable).toEqual(['slides.txt', 'page.pdf'])
		expect((await readStored(RECORD, list, 'claude')).files.map((file) => file.name)).toEqual(['page.pdf'])
	})

	it('refuses a kind it cannot read', async () => {
		disk.set('/downloads/app.exe', 'MZ')
		await expect(attachToProject(RECORD, '/downloads/app.exe')).rejects.toThrow()
	})
})

describe('files added while recording', () => {
	it('wait beside the app and move into the project once it exists', async () => {
		await stagePending('/downloads/slides.txt')
		expect((await listPending()).map((item) => item.name)).toEqual(['slides.txt'])

		const list = await adoptPending(RECORD)

		expect(list.map((item) => item.file)).toEqual(['attachments/slides.txt'])
		expect(disk.get('/documents/DIBE/lesson/attachments/slides.txt')).toBe('slide one')
		expect(await listPending()).toEqual([])
	})

	it('never carry over from a recording that was not saved into the next one', async () => {
		await stagePending('/downloads/slides.txt')

		await discardPending()

		expect(await listPending()).toEqual([])
		expect(await adoptPending(RECORD)).toEqual([])
	})

	it('can be taken back before then', async () => {
		const [item] = await stagePending('/downloads/slides.txt')
		expect(await removePending(item.id)).toEqual([])
		expect(await adoptPending(RECORD)).toEqual([])
	})
})
