/**
 * Markdown tables: the one place that finds them, for the screen's directions and every export.
 * A table is Markdown content, drawn as a table everywhere. Older summaries wrote comparisons as
 * ```` ```dibe:compare ```` blocks; those are read as tables, and the stored text stays as it is.
 * Kept in step with Android's table reader.
 */

export interface TableCells {
	header: string[]
	rows: string[][]
}

const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/
const LEGACY = /^[ \t]*`{3,}[ \t]*dibe[:-](?:compare|table)[ \t]*\n([\s\S]*?)\n[ \t]*`{3,}[ \t]*$/gim
const META = /^\s*(title|type|after)\s*:\s*(.*)$/i

/** A row's cells. `\|` is a pipe inside a cell, not a border. */
export function splitCells(line: string): string[] {
	return line
		.trim()
		.replace(/^\|/, '')
		.replace(/(?<!\\)\|$/, '')
		.split(/(?<!\\)\|/)
		.map((cell) => cell.replace(/\\\|/g, '|').trim())
}

const fit = (row: string[], width: number) => Array.from({ length: width }, (_, i) => row[i] ?? '')

/** The table that starts at `lines[index]`, and the index of the first line after it. */
export function tableAt(lines: string[], index: number): (TableCells & { end: number }) | null {
	const first = lines[index]
	const separator = lines[index + 1] ?? ''
	if (!first.includes('|') || !separator.includes('|') || !SEPARATOR.test(separator)) return null
	const header = splitCells(first)
	if (splitCells(separator).length !== header.length) return null
	let end = index + 2
	while (end < lines.length && lines[end].includes('|') && lines[end].trim()) end++
	return { header, rows: lines.slice(index + 2, end).map((line) => fit(splitCells(line), header.length)), end }
}

function writeTable(title: string, body: string[][]): string {
	const [header, ...rows] = body
	const line = (cells: string[]) => `| ${fit(cells, header.length).map((cell) => cell.replace(/\|/g, '\\|')).join(' | ')} |`
	const table = [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n')
	return title ? `**${title}**\n\n${table}` : table
}

function legacyTable(body: string): string {
	let title = ''
	const lines: string[] = []
	for (const line of body.split('\n')) {
		if (!line.trim()) continue
		const meta = lines.length === 0 ? META.exec(line) : null
		if (!meta) lines.push(line)
		else if (meta[1].toLowerCase() === 'title') title = meta[2].replace(/^["\s]+|["\s]+$/g, '')
	}
	const rows = lines
		.filter((line, i) => !(i === 1 && /^[\s|:-]+$/.test(line)))
		.map(splitCells)
		.filter((row) => row.some(Boolean))
	return rows.length ? writeTable(title, rows) : ''
}

/** `markdown` with each closed comparison block written as a Markdown table, set apart by blank lines. */
export function legacyTables(markdown: string): string {
	return markdown.replace(LEGACY, (block: string, body: string, offset: number) => {
		const table = legacyTable(body)
		if (!table) return ''
		const before = markdown.slice(0, offset)
		const after = markdown.slice(offset + block.length)
		const lead = before && !before.endsWith('\n\n') ? '\n' : ''
		const tail = after && !after.startsWith('\n\n') ? '\n' : ''
		return lead + table + tail
	})
}

/** The direction of the first strong letter: a Hebrew table in an English interface still reads right to left. */
export function textDirection(text: string): 'rtl' | 'ltr' | null {
	const strong = /\p{L}/u.exec(text)?.[0]
	if (!strong) return null
	return /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(strong) ? 'rtl' : 'ltr'
}
