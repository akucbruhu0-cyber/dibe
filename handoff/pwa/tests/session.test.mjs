import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { setImmediate } from 'node:timers'
import { act, cameToFront, closePage, networkBack, newPhone, openPage, record, settle } from './session-harness.mjs'

const MiB = 1024 * 1024
const offline = () => [{ type: 'error', code: 'transport', message: 'desktop asleep' }]

after(closePage)

/** A recording already waiting on the phone when the page opens. */
function waiting(phone, id, { voice, size = 32, createdAt = 1 }) {
	phone.rows.set(id, {
		id,
		createdAt,
		filename: 'recording.webm',
		mime: 'audio/webm',
		lang: null,
		size,
		audio: new Uint8Array(32).fill(voice).buffer,
		attempts: 0,
	})
}

const stored = (phone) => [...phone.rows.values()].map((row) => new Uint8Array(row.audio)[0])
const sent = (phone) => phone.uploads.map((upload) => upload.voice)

/* ------------------------------------------------------------ size limit --- */

test('reaching the size limit sends everything recorded so far, within the desktop limit', async () => {
	const phone = newPhone({ maxAudioBytes: 4 * MiB })
	const page = await openPage()
	await record(page, Array(20).fill(MiB / 4))
	await settle()

	assert.equal(phone.recorder.state, 'inactive')
	assert.equal(page.app.phase, 'done')
	assert.equal(phone.uploads.length, 1)
	assert.equal(phone.uploads[0].size, 12 * (MiB / 4) + phone.recorder.tail)
	assert.equal(phone.toasts.length, 1)
	assert.match(phone.toasts[0], /Sending what was recorded so far/)
})

test('a large last chunk after the limit still fits the desktop limit', async () => {
	const phone = newPhone({ maxAudioBytes: 4 * MiB })
	const page = await openPage()
	await act(() => page.app.startRecording())
	phone.recorder.tail = MiB / 2
	for (let i = 0; i < 20 && phone.recorder.state === 'recording'; i++) await act(() => phone.recorder.chunk(MiB / 4))

	assert.equal(phone.uploads.length, 1)
	assert.ok(phone.uploads[0].size <= 4 * MiB)
})

test('a recording stopped by the size limit waits on the phone when sending fails', async () => {
	const phone = newPhone({ maxAudioBytes: 4 * MiB })
	phone.answer = offline
	const page = await openPage()
	await record(page, Array(20).fill(MiB / 4))

	assert.equal(page.app.failure.code, 'transport')
	assert.deepEqual(stored(phone), [1])
	phone.answer = () => [{ type: 'done', text: 'hello' }]
	await act(() => page.app.pumpOutbox())
	assert.equal(page.app.phase, 'done')
	assert.equal(phone.rows.size, 0)
})

test('recordings already waiting shorten the next one instead of losing it', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'old', { voice: 7, size: 297 * MiB })
	const page = await openPage()
	await record(page, Array(20).fill(MiB / 4))

	assert.equal(phone.recorder.state, 'inactive')
	assert.deepEqual(stored(phone), [7, 1])
	assert.match(phone.toasts[0], /at most 3\.0 MB/)
})

test('a full outbox refuses to record rather than losing the recording afterwards', async () => {
	const phone = newPhone()
	phone.answer = offline
	for (let i = 0; i < 10; i++) waiting(phone, `old-${i}`, { voice: 7, createdAt: i })
	const page = await openPage()
	await act(() => page.app.startRecording())

	assert.equal(phone.micRequests, 0)
	assert.equal(page.app.failure.code, 'outbox_full')
	await act(() => page.app.onDiscard())
	assert.equal(phone.rows.size, 10)
})

/* --------------------------------------------------------------- discard --- */

test('a discarded recording is deleted and never sent, also after a reload', async () => {
	const phone = newPhone()
	phone.answer = offline
	const page = await openPage()
	await record(page, [64])
	await act(() => page.app.stopRecording())
	assert.equal(page.app.phase, 'failed')

	await act(() => page.app.onDiscard())
	assert.equal(phone.rows.size, 0)
	assert.equal(page.app.hasRecording, false)
	assert.deepEqual(page.app.outbox, [])

	await networkBack()
	await cameToFront()
	await act(() => page.app.pumpOutbox())
	await openPage()
	assert.equal(phone.uploads.length, 1)
})

test('after a reload, discarding the failed recording deletes it', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'old', { voice: 7 })
	const page = await openPage()
	assert.equal(page.app.phase, 'failed')
	await act(() => page.app.onDiscard())
	await networkBack()
	assert.equal(phone.rows.size, 0)
	assert.deepEqual(sent(phone), [7])
})

test('discarding the second recording keeps and later sends the first', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'first', { voice: 7 })
	const page = await openPage()
	await record(page, [64])
	await act(() => page.app.stopRecording())
	assert.deepEqual(sent(phone), [7, 1])

	// Coming back to the page retries the recording on screen, so Discard
	// cannot come to mean a different one.
	await cameToFront()
	assert.deepEqual(sent(phone), [7, 1, 1])

	await act(() => page.app.onDiscard())
	assert.deepEqual(stored(phone), [7])
	phone.answer = () => [{ type: 'done', text: 'hello' }]
	await networkBack()
	assert.deepEqual(sent(phone), [7, 1, 1, 7])
	assert.equal(phone.rows.size, 0)
})

test('a denied microphone leaves the waiting recording out of Discard', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'first', { voice: 7 })
	const page = await openPage()
	navigator.mediaDevices.getUserMedia = async () => {
		throw new Error('denied')
	}
	await act(() => page.app.startRecording())
	assert.equal(page.app.failure.code, 'microphone')
	await act(() => page.app.onDiscard())
	assert.deepEqual(stored(phone), [7])
})

test('discarding while a retry is still connecting stops it before any audio leaves', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'old', { voice: 7 })
	const page = await openPage()
	await act(() => {
		void page.app.pumpOutbox()
		page.app.onDiscard()
	})
	assert.deepEqual(sent(phone), [7])
	assert.equal(phone.rows.size, 0)
	assert.equal(page.app.phase, 'idle')
})

test('discarding just as a retry reads the recording stops it before any audio leaves', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'old', { voice: 7 })
	const page = await openPage()
	const { get } = phone.db
	let read
	phone.db.get = async (...args) => {
		const entry = await get(...args)
		await new Promise((resolve) => (read = resolve))
		return entry
	}
	await act(() => page.app.pumpOutbox())
	phone.db.get = get
	await act(() => page.app.onDiscard())
	await act(() => read())
	assert.deepEqual(sent(phone), [7])
	assert.equal(phone.rows.size, 0)
	assert.equal(page.app.phase, 'idle')
})

test('deleting a recording from the list just as a retry picks it up stops the retry', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'old', { voice: 7 })
	const page = await openPage()
	await act(() => page.app.onDiscard())
	waiting(phone, 'next', { voice: 8 })
	const { get } = phone.db
	let read
	phone.db.get = async (...args) => {
		const entry = await get(...args)
		await new Promise((resolve) => (read = resolve))
		return entry
	}
	await act(async () => {
		void page.app.pumpOutbox()
		while (!read) await new Promise((resolve) => setImmediate(resolve))
		page.app.discardQueued('next')
		read()
	})
	phone.db.get = get
	assert.deepEqual(sent(phone), [7])
	assert.equal(phone.rows.size, 0)
})

test('deleting the failed recording from the list also clears its card', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'old', { voice: 7 })
	const page = await openPage()
	await act(() => page.app.discardQueued('old'))
	assert.equal(page.app.hasRecording, false)
	assert.equal(page.app.failure, null)
	assert.equal(phone.rows.size, 0)
})

test('a recording that could not be deleted is reported, not silently kept', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'old', { voice: 7 })
	const page = await openPage()
	const { delete: remove } = phone.db
	phone.db.delete = async () => {
		throw new Error('storage error')
	}
	await act(() => page.app.onDiscard())
	phone.db.delete = remove
	assert.match(phone.toasts[0], /Could not delete the recording/)
})

test('unpairing keeps the recordings that were not sent', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'old', { voice: 7 })
	const page = await openPage()
	assert.equal(page.app.phase, 'failed')
	await act(() => page.app.onUnpair())
	assert.deepEqual(stored(phone), [7])
})

test('unpairing while recording turns the microphone off and keeps the recording', async () => {
	const phone = newPhone()
	const page = await openPage()
	await record(page, [32])
	await act(() => page.app.onUnpair())
	assert.equal(phone.recorder.state, 'inactive')
	assert.deepEqual(stored(phone), [1])
	assert.equal(phone.uploads.length, 0)
	assert.equal(page.app.phase, 'idle')
	assert.equal(page.app.status, '')
})

test('two retry triggers at once send the recording once', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'old', { voice: 7 })
	await openPage()
	await act(() => {
		window.dispatchEvent(new Event('online'))
		document.dispatchEvent(new Event('visibilitychange'))
	})
	assert.deepEqual(sent(phone), [7, 7])
})

/* ------------------------------------------------------ dropped connection --- */

/** The page came back to the front and heard nothing from the desktop since. */
async function goSilent(page, t) {
	assert.equal(page.app.phase, 'sending')
	await new Promise((resolve) => setTimeout(resolve, 5))
	t.mock.timers.enable({ apis: ['setTimeout'] })
	await cameToFront()
	await act(() => t.mock.timers.tick(20_000))
	t.mock.timers.reset()
	assert.equal(page.app.failure.code, 'connection_lost')
}

/** An upload under way when the connection dropped. */
async function stalled(phone, t) {
	phone.answer = () => null
	waiting(phone, 'old', { voice: 7 })
	const page = await openPage()
	await goSilent(page, t)
	return page
}

test('discarding while the connection hangs means a late connection sends nothing', async (t) => {
	const phone = newPhone()
	waiting(phone, 'old', { voice: 7 })
	const { arrayBuffer } = Blob.prototype
	let connect
	t.after(() => (Blob.prototype.arrayBuffer = arrayBuffer))
	Blob.prototype.arrayBuffer = async function () {
		await new Promise((resolve) => (connect = resolve))
		return arrayBuffer.call(this)
	}
	const page = await openPage()
	await goSilent(page, t)
	await act(() => page.app.onDiscard())
	await act(() => connect())
	assert.deepEqual(sent(phone), [])
	assert.equal(page.app.phase, 'idle')
	assert.deepEqual(phone.reloads, [])
})

test('discarding a stalled upload reloads the page, the only way to end it', async (t) => {
	const phone = newPhone()
	const page = await stalled(phone, t)
	await act(() => page.app.onDiscard())
	assert.deepEqual(phone.reloads, [[]], 'reloaded once, after the recording was deleted')
})

test('an ordinary discard does not reload the page', async () => {
	const phone = newPhone()
	phone.answer = offline
	waiting(phone, 'old', { voice: 7 })
	const page = await openPage()
	await act(() => page.app.onDiscard())
	assert.deepEqual(phone.reloads, [])
})

test('deleting a stalled upload never interrupts a recording in progress', async (t) => {
	const phone = newPhone()
	const page = await stalled(phone, t)
	await record(page, [64])
	await act(() => page.app.discardQueued('old'))
	assert.equal(phone.rows.size, 0)
	assert.deepEqual(phone.reloads, [])
	assert.equal(page.app.phase, 'recording')
	await act(() => page.app.stopRecording())
	assert.deepEqual(sent(phone), [7, 1])
})

test('a given-up upload cannot disturb the next one', async (t) => {
	const phone = newPhone()
	const page = await stalled(phone, t)
	await record(page, [64])
	await act(() => page.app.stopRecording())
	assert.equal(page.app.phase, 'sending')

	await act(() => phone.uploads[0].event({ type: 'done', text: 'old words' }))
	assert.equal(page.app.phase, 'sending')
	assert.equal(page.app.transcript, '')
	await act(() => phone.uploads[1].event({ type: 'done', text: 'new words' }))
	assert.equal(page.app.transcript, 'new words')
})

/* ------------------------------------------------- storage that refuses --- */

test('a recording the phone cannot store is sent anyway, and the user is told to keep the page open', async () => {
	const phone = newPhone()
	const page = await openPage()
	const { put } = phone.db
	phone.db.put = async () => {
		throw new DOMException('disk full', 'QuotaExceededError')
	}
	await record(page, [MiB])
	await act(() => page.app.stopRecording())
	phone.db.put = put

	assert.deepEqual(sent(phone), [1])
	assert.equal(page.app.phase, 'done')
	assert.match(phone.toasts[0], /Keep this page open/)
	assert.equal(page.app.outbox.length, 0)
})

test('when sending it fails too, Retry sends it and Discard deletes it', async () => {
	const phone = newPhone()
	const page = await openPage()
	const { put } = phone.db
	phone.db.put = async () => {
		throw new Error('storage error')
	}
	phone.answer = offline
	await record(page, [MiB])
	await act(() => page.app.stopRecording())
	assert.equal(page.app.phase, 'failed')
	assert.equal(page.app.outbox.length, 1)

	phone.answer = () => [{ type: 'done', text: 'hello' }]
	await act(() => page.app.pumpOutbox())
	assert.deepEqual(sent(phone), [1, 1])
	assert.equal(page.app.phase, 'done')

	phone.answer = offline
	phone.voice = 2
	await record(page, [MiB])
	await act(() => page.app.stopRecording())
	await act(() => page.app.onDiscard())
	phone.db.put = put
	await networkBack()
	assert.deepEqual(sent(phone), [1, 1, 2])
	assert.equal(page.app.outbox.length, 0)
})
