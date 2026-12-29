import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ASK, askSystem, FORMATS, MANUAL, manualRequest, PARTS, partSystem, SUBJECTS, summarySystem, SYSTEM, VISUAL_KINDS, VISUALS } from './prompts'

const golden = JSON.parse(readFileSync(new URL('../../../../android/app/src/test/resources/ai/golden.json', import.meta.url), 'utf8')).prompts

/** Android reads the same file (ai/Prompts.kt), so both apps ask the model the same thing. */
describe('prompts', () => {
	it('match golden', () => {
		expect(SYSTEM).toBe(golden.system)
		expect(VISUALS).toBe(golden.visuals)
		expect(PARTS).toBe(golden.parts)
		expect(ASK).toBe(golden.ask)
		expect(MANUAL).toBe(golden.manual)
		expect(SUBJECTS).toEqual(golden.subjects)
		expect(FORMATS).toEqual(golden.formats)
		expect(VISUAL_KINDS).toEqual(Object.keys(golden.formats))
	})

	it('fills the system message for each request', () => {
		expect(summarySystem('Hebrew', false)).toBe(golden.system.replace('{language}', 'Hebrew'))
		expect(summarySystem('Hebrew', false)).not.toContain('visuals:')
		const withVisuals = summarySystem('Hebrew', true)
		expect(withVisuals).toContain('understand the main material')
		expect(withVisuals).not.toMatch(/\{language\}|\{subject\}/)
		expect(partSystem('English')).toBe(`${golden.system.replace('{language}', 'English')}\n\n${golden.parts}`)
		expect(askSystem('English')).toContain(`${golden.ask}\n\n`)
		expect(askSystem('English')).toContain('understand the answer')
	})

	it('fills the manual request once, leaving braces in the user text alone', () => {
		const request = manualRequest('pie', 'the {transcript} split', 'S $& {summary}', 'T', 'Hebrew')
		expect(request).toContain('Add one visual to the summary below: a pie chart, showing the {transcript} split.')
		expect(request).toContain(golden.formats.pie)
		expect(request).toContain('<summary>\nS $& {summary}\n</summary>')
		expect(request).toContain('<transcript>\nT\n</transcript>')
	})
})
