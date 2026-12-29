import { describe, expect, it } from 'vitest'
import { audioOptions, filtersOf, hasPreset, processesAudio, setPreset } from './audio-processing'

const HUM = 'highpass=f=100'
const VOICES = 'speechnorm=e=25:r=0.0005:l=1'

describe('the ready-made options write the command', () => {
	it('adds and removes one option without touching the others', () => {
		const voices = setPreset(null, 'voices', true)
		expect(voices).toBe(`-af ${VOICES}`)
		// The hum goes first whatever was switched on first: levelling the voices would raise it too.
		const both = setPreset(voices, 'hum', true)
		expect(both).toBe(`-af ${HUM},${VOICES}`)
		expect(setPreset(both, 'voices', false)).toBe(`-af ${HUM}`)
		expect(setPreset(`-af ${HUM}`, 'hum', false)).toBeNull()
	})

	it('reads its state back from the command, so the box and the switches always agree', () => {
		expect(hasPreset(`-af ${HUM},${VOICES}`, 'hum')).toBe(true)
		expect(hasPreset(`-af ${VOICES}`, 'hum')).toBe(false)
		expect(hasPreset(null, 'hum')).toBe(false)
	})

	it('keeps a filter the user typed next to the options', () => {
		expect(setPreset('-af volume=2', 'hum', true)).toBe(`-af ${HUM},volume=2`)
		expect(setPreset(`-af ${HUM},volume=2`, 'hum', false)).toBe('-af volume=2')
	})

	it('leaves a command it cannot add to exactly as it was written', () => {
		for (const command of ['-ss 10 -af volume=2', '-af "highpass=f=80, volume=2"', '-t 60', '-af aeval=val(0)\\,val(1)']) {
			expect(filtersOf(command), command).toBeNull()
			expect(setPreset(command, 'hum', true), command).toBe(command)
		}
	})
})

describe('what a transcription is sent', () => {
	it('sends the command only when there is one', () => {
		expect(audioOptions({ normalize_loudness: true, custom_command: null })).toEqual({ normalize_loudness: true, ffmpeg_command: null })
		expect(audioOptions({ normalize_loudness: false, custom_command: '  ' })).toEqual({ normalize_loudness: false, ffmpeg_command: null })
		expect(audioOptions({ normalize_loudness: false, custom_command: ' -af volume=2 ' })).toEqual({
			normalize_loudness: false,
			ffmpeg_command: '-af volume=2',
		})
	})

	it('counts either setting as processing, and an empty box as none', () => {
		expect(processesAudio({ normalize_loudness: true, custom_command: null })).toBe(true)
		expect(processesAudio({ normalize_loudness: false, custom_command: '-af volume=2' })).toBe(true)
		expect(processesAudio({ normalize_loudness: false, custom_command: ' ' })).toBe(false)
	})
})
