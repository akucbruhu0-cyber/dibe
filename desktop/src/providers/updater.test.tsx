// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useContext, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setBusy } from '~/lib/busy'
import { m } from '~/paraglide/messages.js'
import { UpdaterContext, UpdaterProvider } from './updater'

const mocks = vi.hoisted(() => ({ check: vi.fn(), ask: vi.fn(), message: vi.fn(), invoke: vi.fn(), relaunch: vi.fn() }))
vi.mock('@tauri-apps/plugin-updater', () => ({ check: mocks.check }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: mocks.ask, message: mocks.message }))
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: mocks.relaunch }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))

const update = () => ({ available: true, version: '1.6.0', download: vi.fn(async () => {}), install: vi.fn(async () => {}) })

function Probe() {
	const { availableUpdate, updateApp, checkNow } = useContext(UpdaterContext)
	const [result, setResult] = useState('')
	return (
		<>
			<p data-testid="available">{String(availableUpdate)}</p>
			<button onClick={() => void updateApp()}>update</button>
			<button onClick={() => void checkNow().then(setResult)}>check</button>
			<p data-testid="result">{result}</p>
		</>
	)
}

const mount = () =>
	render(
		<UpdaterProvider>
			<Probe />
		</UpdaterProvider>,
	)
const available = () => screen.getByTestId('available').textContent

beforeEach(() => {
	mocks.check.mockResolvedValue(null)
	mocks.ask.mockResolvedValue(true)
})
afterEach(() => {
	cleanup()
	setBusy('recording', false)
	vi.useRealTimers()
	vi.clearAllMocks()
})

describe('UpdaterProvider', () => {
	it('looks again every six hours: DIBE can stay open for days', async () => {
		vi.useFakeTimers()
		mount()
		expect(mocks.check).toHaveBeenCalledTimes(1)
		const found = update()
		mocks.check.mockResolvedValue(found)

		await act(async () => vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000))

		expect(mocks.check).toHaveBeenCalledTimes(2)
		expect(available()).toBe('true')
		expect(found.download).not.toHaveBeenCalled()
	})

	it('says what a check asked for by hand found', async () => {
		mount()
		fireEvent.click(screen.getByText('check'))
		await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('latest'))

		mocks.check.mockRejectedValue(new Error('offline'))
		fireEvent.click(screen.getByText('check'))
		await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('failed'))

		mocks.check.mockResolvedValue(update())
		fireEvent.click(screen.getByText('check'))
		await waitFor(() => expect(screen.getByTestId('result').textContent).toBe('available'))
	})

	it('does not touch anything while recording or transcribing', async () => {
		const found = update()
		mocks.check.mockResolvedValue(found)
		mount()
		await waitFor(() => expect(available()).toBe('true'))
		setBusy('recording', true)

		await act(async () => fireEvent.click(screen.getByText('update')))

		expect(mocks.message).toHaveBeenCalledWith(m.updateWhileBusy(), expect.anything())
		expect(found.download).not.toHaveBeenCalled()
		expect(mocks.invoke).not.toHaveBeenCalled()
	})

	it('does not install over work that started during the download', async () => {
		const found = update()
		found.download.mockImplementation(async () => setBusy('recording', true))
		mocks.check.mockResolvedValue(found)
		mount()
		await waitFor(() => expect(available()).toBe('true'))

		await act(async () => fireEvent.click(screen.getByText('update')))

		expect(found.download).toHaveBeenCalled()
		expect(found.install).not.toHaveBeenCalled()
		expect(mocks.relaunch).not.toHaveBeenCalled()
		expect(available()).toBe('true')
	})

	it('downloads, stops the engine, installs and offers to relaunch when idle', async () => {
		const found = update()
		mocks.check.mockResolvedValue(found)
		mount()
		await waitFor(() => expect(available()).toBe('true'))

		await act(async () => fireEvent.click(screen.getByText('update')))

		await waitFor(() => expect(mocks.relaunch).toHaveBeenCalled())
		expect(mocks.invoke).toHaveBeenCalledWith('stop_api_server')
		expect(found.install).toHaveBeenCalled()
	})
})
