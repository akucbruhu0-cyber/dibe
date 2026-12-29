import * as dialog from '@tauri-apps/plugin-dialog'
import * as process from '@tauri-apps/plugin-process'
import { DownloadEvent, Update, check as checkUpdate } from '@tauri-apps/plugin-updater'
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { m } from '~/paraglide/messages.js'
import { ErrorModalContext } from './error-modal'
import { ModifyState } from '~/lib/types'
import { invoke } from '@tauri-apps/api/core'
import { isBusy } from '~/lib/busy'

/** DIBE can stay open in the tray for days, so one look at launch is not enough. */
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000

export type UpdateCheck = 'available' | 'latest' | 'failed'
// Define the context type

/** Dev-only: pretend an update is waiting so the update affordances can be eyeballed. */
export const FAKE_UPDATE_KEY = 'vibe_fake_update'
export const devToolsEnabled = import.meta.env.DEV

type UpdaterContextType = {
	availableUpdate: boolean
	setAvailableUpdate: ModifyState<boolean>
	updating: boolean
	setUpdating: ModifyState<boolean>
	manifest?: Update
	setManifest: ModifyState<Update | undefined>
	updateApp: () => Promise<void>
	/** A check the user asked for: unlike the background ones, it reports what it found. */
	checkNow: () => Promise<UpdateCheck>
	progress: number | null
	/** Dev-only switch that fakes `availableUpdate`; always false in release builds. */
	fakeUpdate: boolean
	setFakeUpdate: (value: boolean) => void
}

// Create the context
export const UpdaterContext = createContext<UpdaterContextType>({
	availableUpdate: false,
	setAvailableUpdate: () => {},
	updating: false,
	setUpdating: () => {},
	setManifest: () => {},
	updateApp: async () => {},
	checkNow: async () => 'latest',
	progress: null,
	fakeUpdate: false,
	setFakeUpdate: () => {},
})

export function UpdaterProvider({ children }: { children: React.ReactNode }) {
	const [availableUpdate, setAvailableUpdate] = useState(false)
	const [update, setUpdate] = useState<Update | undefined>()
	const [updating, setUpdating] = useState(false)
	const [totalSize, setTotal] = useState<number | null>(null)
	const [partSize, setPartSize] = useState<number | null>(null)
	const { setState: setErrorModal } = useContext(ErrorModalContext)
	const [progress, setProgress] = useState<number | null>(null)
	const [fakeUpdate, setFakeUpdateState] = useState(() => {
		if (!devToolsEnabled) return false
		try {
			return localStorage.getItem(FAKE_UPDATE_KEY) === '1'
		} catch {
			return false
		}
	})

	function setFakeUpdate(value: boolean) {
		setFakeUpdateState(value)
		try {
			localStorage.setItem(FAKE_UPDATE_KEY, value ? '1' : '0')
		} catch {
			/* private mode — the flag still holds for this session */
		}
	}

	useEffect(() => {
		if (partSize && totalSize) {
			setProgress((partSize / totalSize) * 100)
		}
	}, [partSize])

	const checkNow = useCallback(async (): Promise<UpdateCheck> => {
		try {
			const newUpdate = await checkUpdate()
			if (!newUpdate) return 'latest'
			setAvailableUpdate(true)
			setUpdate(newUpdate)
			return 'available'
		} catch (error) {
			console.error('update check failed:', error)
			return 'failed'
		}
	}, [])

	useEffect(() => {
		void checkNow()
		const timer = window.setInterval(() => void checkNow(), CHECK_EVERY_MS)
		return () => window.clearInterval(timer)
	}, [checkNow])

	/** Says why the update waits, when it has to. */
	async function waitsForWork() {
		if (!isBusy()) return false
		await dialog.message(m.updateWhileBusy(), { title: m.updateVersion(), kind: 'info' })
		return true
	}

	async function askForRelaunch() {
		const shouldRelaunch = await dialog.ask(m.askForRelaunchBody(), {
			title: m.askForRelaunchTitle(),
			kind: 'info',
			cancelLabel: m.cancelRelaunch(),
			okLabel: m.confirmRelaunch(),
		})
		if (shouldRelaunch && !(await waitsForWork())) {
			console.info('relaunch....')
			await process.relaunch()
		}
	}

	function onDownloadEvent(downloadEvent: DownloadEvent) {
		switch (downloadEvent.event) {
			case 'Started': {
				setTotal(downloadEvent.data.contentLength!)
				break
			}
			case 'Progress': {
				setPartSize((prev) => (prev ?? 0) + downloadEvent.data.chunkLength)
				break
			}
		}
	}

	async function downloadAndInstall() {
		setUpdating(true)
		setProgress(0)
		console.info(`Installing update ${update?.version}, ${update?.date}, ${update?.body}`)
		await update?.download(onDownloadEvent)
		// Work may have started during the download. Nothing is installed over it; the next click retries.
		if (await waitsForWork()) {
			resetProgress()
			return
		}
		// Windows cannot replace the bundled server.exe while it is running. Stop it
		// only after the update has downloaded so transcription remains available
		// while the (potentially long) download is in progress.
		await invoke('stop_api_server')
		await update?.install()
		resetProgress()
		await askForRelaunch()
		setAvailableUpdate(false)
	}

	function resetProgress() {
		setUpdating(false)
		setTotal(null)
		setPartSize(null)
		setProgress(null)
	}

	async function updateApp() {
		if (await waitsForWork()) return
		if (fakeUpdate && !update) {
			await dialog.message('This is a faked update (dev mode). No download will happen.', { title: m.updateVersion(), kind: 'info' })
			return
		}
		const shouldUpdate = await dialog.ask(m.askForUpdateBody({ version: String(update?.version ?? '') }), {
			title: m.askForUpdateTitle(),
			kind: 'info',
			cancelLabel: m.cancelUpdate(),
			okLabel: m.confirmUpdate(),
		})
		if (shouldUpdate) {
			try {
				await downloadAndInstall()
			} catch (e) {
				console.error(e)
				setUpdating(false)
				setErrorModal?.({ open: true, log: String(e) })
			}
		}
	}

	return (
		<UpdaterContext.Provider
			value={{
				availableUpdate: availableUpdate || fakeUpdate,
				setAvailableUpdate,
				fakeUpdate,
				setFakeUpdate,
				manifest: update,
				setManifest: setUpdate,
				updating,
				setUpdating,
				updateApp,
				checkNow,
				progress,
			}}>
			{children}
		</UpdaterContext.Provider>
	)
}
