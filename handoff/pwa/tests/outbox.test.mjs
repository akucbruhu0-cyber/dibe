import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newPhone } from './session-harness.mjs'

// Imported late: the harness has to put its fake IndexedDB in place first.
const { addRecording, deleteEntry, markAttempt } = await import('../src/lib/outbox.ts')

test('noting a failed attempt cannot bring back a recording deleted meanwhile', async () => {
	const phone = newPhone()
	const { id } = await addRecording({ blob: new Blob(['audio']), filename: 'recording.webm', mime: 'audio/webm', lang: null })
	await Promise.all([markAttempt(id, 'desktop asleep'), deleteEntry(id)])
	assert.equal(phone.rows.size, 0)
})
