// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { toDocx } from '~/lib/docx'
import { zipSync } from 'fflate'
import { attachmentKind, docxText, pptxText } from './attachments'

describe('pptxText', () => {
	const slide = (...lines: string[]) =>
		new TextEncoder().encode(
			`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${lines.map((line) => `<a:p>${line.split('|').map((run) => `<a:r><a:t>${run}</a:t></a:r>`).join('')}</a:p>`).join('')}</p:sld>`,
		)

	it('reads every slide’s text in slide order, joining the runs of a line', () => {
		const deck = zipSync({ 'ppt/slides/slide10.xml': slide('סוף'), 'ppt/slides/slide2.xml': slide('מבוא ל|לוגיקה', '', 'A &amp; B'), 'ppt/notesSlides/notesSlide1.xml': slide('לא') })

		expect(pptxText(deck)).toBe('--- Slide 2 ---\nמבוא ללוגיקה\nA & B\n\n--- Slide 10 ---\nסוף')
		expect(attachmentKind('deck.PPTX')).toBe('text')
	})

	it('refuses a file that unpacks to far more than a presentation could hold', () => {
		const bomb = zipSync({ 'ppt/slides/slide1.xml': new Uint8Array(101 * 1024 * 1024) })

		expect(() => pptxText(bomb)).toThrow('too large')
	})

	it('refuses a zip with no slides', () => {
		expect(() => pptxText(zipSync({ 'word/document.xml': slide('x') }))).toThrow('Not a presentation')
	})
})

describe('docxText', () => {
	it('reads the paragraphs of a Word document, Hebrew included', async () => {
		const blob = await toDocx('שיעור', [{ start: 0, stop: 100, text: 'שלום & להתראות' }], 'rtl', 'Speaker', { content: 'both', summary: 'לקרוא את פרק ד' })
		const text = docxText(new Uint8Array(await blob.arrayBuffer()))

		expect(text).toContain('שלום & להתראות')
		expect(text).toContain('לקרוא את פרק ד')
		expect(text).not.toMatch(/<w:/)
		expect(attachmentKind('/notes/שיעור.DOCX')).toBe('text')
	})

	it('refuses a zip that is not a Word document', () => {
		expect(() => docxText(new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]))).toThrow('Not a Word document')
	})
})
