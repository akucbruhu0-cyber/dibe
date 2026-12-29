import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const conf = JSON.parse(readFileSync(join(__dirname, '../../src-tauri/tauri.conf.json'), 'utf8'))
const mainCapability = JSON.parse(readFileSync(join(__dirname, '../../src-tauri/capabilities/main.json'), 'utf8'))

it('main_window_can_be_dragged', () => {
	// The title bar is an overlay, so `data-tauri-drag-region` is the only way to move the window,
	// and it calls window.startDragging — which `core:window:default` does not allow.
	expect(mainCapability.permissions).toContain('core:window:allow-start-dragging')
})

const VIBE_UPDATER_KEY_ID = 'FE52D6B153854188'

it('updater_reads_this_forks_releases', () => {
	expect(conf.plugins.updater.endpoints).toEqual(['https://github.com/akucbruhu0-cyber/dibe/releases/latest/download/latest.json'])
})

it('updater_trusts_the_forks_own_key_not_vibes', () => {
	// Nobody here holds Vibe's private key, so a build trusting its public key could never be updated.
	const key = Buffer.from(conf.plugins.updater.pubkey, 'base64').toString()
	expect(key).toContain('minisign public key')
	expect(key).not.toContain(VIBE_UPDATER_KEY_ID)
})

it('local_builds_need_no_signing_key', () => {
	// The release workflow packages and signs the update files itself, so `chore upgrade` needs no private key.
	expect(conf.bundle.createUpdaterArtifacts).toBe(false)
})
