// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { finishWordAnimationsOnReturn, shouldAnimate } from './live-motion'

const heard = { visible: true, reducedMotion: false, addedLines: 1 }

describe('shouldAnimate', () => {
	it('lets a line that just arrived rise in', () => {
		expect(shouldAnimate(heard)).toBe(true)
	})

	it('writes plainly while nobody can see the window', () => {
		expect(shouldAnimate({ ...heard, visible: false })).toBe(false)
	})

	it('writes a backlog plainly, even in a visible window', () => {
		expect(shouldAnimate({ ...heard, addedLines: 20 })).toBe(false)
	})

	it('respects reduced motion', () => {
		expect(shouldAnimate({ ...heard, reducedMotion: true })).toBe(false)
	})
})

describe('finishWordAnimationsOnReturn', () => {
	afterEach(() => vi.restoreAllMocks())

	function comeBack(state: DocumentVisibilityState) {
		vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
		document.dispatchEvent(new Event('visibilitychange'))
	}

	it('jumps waiting words to their end on return, and leaves other motion alone', () => {
		const word = { animationName: 'word-in', finish: vi.fn() }
		const glow = { animationName: 'glow-breath', finish: vi.fn() }
		document.getAnimations = () => [word, glow] as unknown as Animation[]
		const stop = finishWordAnimationsOnReturn()

		comeBack('hidden')
		expect(word.finish).not.toHaveBeenCalled()

		comeBack('visible')
		expect(word.finish).toHaveBeenCalledOnce()
		expect(glow.finish).not.toHaveBeenCalled()

		stop()
		comeBack('visible')
		expect(word.finish).toHaveBeenCalledOnce()
	})
})
