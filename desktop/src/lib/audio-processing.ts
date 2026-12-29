import type { FfmpegOptions } from '~/providers/preference'

/**
 * The ready-made options of settings, audio processing. Each is one ffmpeg filter, and switching it
 * writes the filter into the custom command, which stays the only thing that is stored: the box and
 * the switches cannot disagree. In the order they run, which matters: a hum goes before the voices
 * are levelled, or it would be raised with them.
 *
 * Both were chosen by counting wrong words on damaged Hebrew clips. Noise reduction (`afftdn`) was
 * tried too and is not here: it changed nothing on light noise and made strong noise worse.
 */
const PRESETS = {
	/** Mains hum, air conditioning, a car: a strong one can make the whole transcript come out empty. */
	hum: 'highpass=f=100',
	/** Raises whoever is far from the microphone up to whoever is near it. */
	voices: 'speechnorm=e=25:r=0.0005:l=1',
} as const

export type AudioPreset = keyof typeof PRESETS

/** The filters of a plain `-af a,b` command; null for one written by hand in a way options cannot be added to. */
export function filtersOf(command: string | null): string[] | null {
	if (!command?.trim()) return []
	// Quotes and backslashes can hide a comma that does not separate filters.
	const chain = /^-af\s+([^\s"'\\]+)$/.exec(command.trim())?.[1]
	return chain ? chain.split(',') : null
}

export function hasPreset(command: string | null, preset: AudioPreset): boolean {
	return filtersOf(command)?.includes(PRESETS[preset]) ?? false
}

/** The command with `preset` switched on or off. The user's own filters stay, after the ready-made ones. */
export function setPreset(command: string | null, preset: AudioPreset, on: boolean): string | null {
	const filters = filtersOf(command)
	if (!filters) return command
	const known = Object.keys(PRESETS) as AudioPreset[]
	const next = [
		...known.filter((key) => (key === preset ? on : filters.includes(PRESETS[key]))).map((key) => PRESETS[key]),
		...filters.filter((filter) => !known.some((key) => PRESETS[key] === filter)),
	]
	return next.length ? `-af ${next.join(',')}` : null
}

/** What every transcription, the dictation's included, is sent of these settings. */
export function audioOptions({ normalize_loudness, custom_command }: FfmpegOptions) {
	return { normalize_loudness, ffmpeg_command: custom_command?.trim() || null }
}

/** Whether the audio is processed before it is transcribed, which takes extra time. */
export function processesAudio({ normalize_loudness, custom_command }: FfmpegOptions): boolean {
	return normalize_loudness || Boolean(custom_command?.trim())
}
