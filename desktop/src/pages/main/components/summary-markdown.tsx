import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { legacyTables, textDirection } from '~/lib/markdown-tables'
import { parseVisual, visualKind } from '~/lib/visuals'
import { VisualCard } from './visual-card'

interface TextNode {
	type: string
	value?: string
	children?: TextNode[]
}

const textOf = (node: TextNode): string => node.value ?? node.children?.map(textOf).join(' ') ?? ''

const components: Components = {
	/** A ```` ```dibe:… ```` block draws as a visual; one that doesn't parse is left out rather than shown raw. */
	pre({ node, children, ...rest }) {
		const code = node?.children[0]
		if (code?.type === 'element') {
			const kind = visualKind(String((code.properties.className as string[] | undefined)?.[0] ?? ''))
			if (kind) {
				const visual = parseVisual(kind, code.children.map((child) => (child.type === 'text' ? child.value : '')).join(''))
				return visual ? <VisualCard visual={visual} /> : null
			}
		}
		return <pre {...rest}>{children}</pre>
	},
	// The frame scrolls a wide table inside itself, and reads in the table's own direction.
	table: ({ node, children }) => (
		<div className="md-table not-prose" dir={(node && textDirection(textOf(node as TextNode))) ?? undefined}>
			<table>{children}</table>
		</div>
	),
	// The model's column alignment is dropped. Each cell's text finds its own direction inside the cell:
	// on the cell itself that would move its borders and alignment out of line with its column.
	th: ({ children }) => (
		<th>
			<div dir="auto">{children}</div>
		</th>
	),
	td: ({ children }) => (
		<td>
			<div dir="auto">{children}</div>
		</td>
	),
}

// A single tilde means "about" far more often than strikethrough.
const plugins = [[remarkGfm, { singleTilde: false }] as [typeof remarkGfm, { singleTilde: boolean }]]

/** Everything the model writes: Markdown with tables, and its visuals drawn. */
export function SummaryMarkdown({ text }: { text: string }) {
	return (
		<Markdown remarkPlugins={plugins} components={components}>
			{legacyTables(text)}
		</Markdown>
	)
}
