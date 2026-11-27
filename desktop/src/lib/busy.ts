/**
 * Work that must not be cut off by an update: installing one stops the engine, and on Windows closes
 * the app at once. Whoever starts such work says so here, under its own name.
 */
const reasons = new Set<string>()

export function setBusy(reason: 'recording' | 'transcribing' | 'ai' | 'dictation', busy: boolean) {
	if (busy) reasons.add(reason)
	else reasons.delete(reason)
}

export const isBusy = () => reasons.size > 0
