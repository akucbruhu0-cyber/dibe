/**
 * When heard words may rise in, on the live transcript.
 *
 * A CSS animation created while the window is not being drawn does not run: it waits for the first
 * frame, so everything written while the reader was away starts together on their return (and stays
 * invisible until then, because of `animation-fill-mode: both`). Motion here is a sign that words are
 * arriving now; text nobody saw arrive is simply there.
 */

export interface Arrival {
	/** `document.visibilityState === 'visible'` at the moment the lines are written. */
	visible: boolean
	reducedMotion: boolean
	/** Lines written in this one pass. Live speech adds them one or two at a time. */
	addedLines: number
}

/**
 * More lines than this in one pass is a backlog, not speech. Ordinary pushes (1–3 s of audio, and the
 * battery saver's 10 s) should stay under it; its 30 s setting may not, and then just appears.
 * ponytail: an estimate, not measured; raise it if live lines are seen arriving without motion.
 */
const MAX_LIVE_LINES = 4

/** Whether the lines being written now should rise in word by word, or just appear. */
export function shouldAnimate({ visible, reducedMotion, addedLines }: Arrival): boolean {
	return visible && !reducedMotion && addedLines <= MAX_LIVE_LINES
}

/**
 * Catches what `shouldAnimate` cannot: words written just before the page learned it was hidden. On
 * return their waiting animations jump to the end. Returns the unsubscribe.
 */
export function finishWordAnimationsOnReturn(): () => void {
	const finish = () => {
		if (document.visibilityState !== 'visible') return
		for (const animation of document.getAnimations?.() ?? []) {
			if ((animation as CSSAnimation).animationName === 'word-in') animation.finish()
		}
	}
	document.addEventListener('visibilitychange', finish)
	return () => document.removeEventListener('visibilitychange', finish)
}
