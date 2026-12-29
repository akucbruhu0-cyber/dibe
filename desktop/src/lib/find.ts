/**
 * Find in the transcript and the summary: the text matching, shared in its rules with Android.
 * Hebrew is searched the way it is typed: vowel points and cantillation marks are ignored, and the
 * Hebrew (and curly) quote marks and hyphen match the keyboard's.
 */

/** Points and cantillation, minus the maqaf (a hyphen) and the other punctuation in that range. */
const POINTS = /[֑-ׇֽֿׁׂׅׄ]/
const LOOKALIKES: Record<string, string> = { '״': '"', '“': '"', '”': '"', '׳': "'", '‘': "'", '’': "'", '־': '-' }

/** The text as it is compared, and for each of its characters where it sat in the original. */
function normalize(text: string) {
	let value = ''
	const at: number[] = []
	for (let index = 0; index < text.length; index++) {
		const character = text[index]
		if (POINTS.test(character)) continue
		for (const folded of (LOOKALIKES[character] ?? character).toLowerCase()) {
			value += folded
			at.push(index)
		}
	}
	// One past the end, so a match's end also takes in the points that follow its last letter.
	at.push(text.length)
	return { value, at }
}

/** Where `query` occurs in `text`, as `[start, end)` pairs in the original text. */
export function findRanges(text: string, query: string): [number, number][] {
	const needle = normalize(query).value
	if (!needle) return []
	const { value, at } = normalize(text)
	const ranges: [number, number][] = []
	for (let from = value.indexOf(needle); from >= 0; from = value.indexOf(needle, from + needle.length)) {
		ranges.push([at[from], at[from + needle.length]])
	}
	return ranges
}

export interface RowMatch {
	row: number
	/** Which of the row's matches this is. */
	occurrence: number
}

/** Every match in a list of lines: for the virtualized transcript, whose lines are mostly not on the page. */
export function matchRows(lines: string[], query: string): RowMatch[] {
	return lines.flatMap((line, row) => findRanges(line, query).map((_, occurrence) => ({ row, occurrence })))
}

/** What a match may not cross: the end of one of these is not next to the start of the next. */
const BLOCK = 'p,li,h1,h2,h3,h4,h5,h6,td,th,blockquote,figcaption,pre,div'
const SKIPPED = 'button,textarea,input,select,svg,[aria-hidden="true"],[data-find-skip]'

/** The matches in what `root` shows, in reading order, as DOM ranges. Nothing in the DOM is changed. */
export function domMatches(root: Element, query: string): Range[] {
	if (!normalize(query).value) return []
	// Each block's text nodes together: a phrase runs across word spans and bold or italic marks.
	const blocks: Text[][] = []
	let owner: Element | null = null
	const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
	for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
		const parent = node.parentElement
		if (!parent || parent.closest(SKIPPED)) continue
		const block = parent.closest(BLOCK)
		if (block !== owner || !blocks.length) blocks.push([])
		owner = block
		blocks[blocks.length - 1].push(node)
	}

	return blocks.flatMap((nodes) => {
		const starts: number[] = []
		let text = ''
		for (const node of nodes) {
			starts.push(text.length)
			text += node.data
		}
		/** The node holding the character at `offset`, and the offset inside it. */
		const point = (offset: number) => {
			let index = starts.length - 1
			while (starts[index] > offset) index--
			return [nodes[index], offset - starts[index]] as const
		}
		return findRanges(text, query).map(([start, end]) => {
			const range = root.ownerDocument.createRange()
			range.setStart(...point(start))
			const [node, offset] = point(end - 1)
			range.setEnd(node, offset + 1)
			return range
		})
	})
}
