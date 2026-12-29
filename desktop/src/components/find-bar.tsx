/**
 * Cmd/Ctrl+F over whatever is being read: the finished transcript, the live one, and the summary.
 * Matches are highlighted with the CSS Custom Highlight API, which paints ranges without touching the
 * DOM — the live transcript is an editable document, where a <mark> would be saved as an edit.
 */
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '~/components/ui/button'
import { domMatches, matchRows } from '~/lib/find'
import { cn } from '~/lib/style'
import { m } from '~/paraglide/messages.js'

/**
 * A list too long to be on the page at once. It is searched by its data; each row on the page marks
 * the element holding its text with `data-find-row`.
 */
export interface FindSource {
	lines: string[]
	scrollToRow: (row: number) => void
}

const SourceContext = createContext<((source: FindSource | null) => void) | null>(null)

/** Hands the surrounding `FindScope` a virtualized list's data; null while there is none. */
export function useFindSource(source: FindSource | null) {
	const register = useContext(SourceContext)
	useEffect(() => {
		register?.(source)
		return () => register?.(null)
	}, [register, source])
}

export interface FindControl {
	open: boolean
	/** Bumped by every request to open, so a bar already open takes the focus again. */
	request: number
	show: () => void
	hide: () => void
}

/** The bar's open state, for a screen whose search button lives outside the scope. */
export function useFindControl(): FindControl {
	const [state, setState] = useState({ open: false, request: 0 })
	const show = useCallback(() => setState((current) => ({ open: true, request: current.request + 1 })), [])
	const hide = useCallback(() => setState((current) => (current.open ? { ...current, open: false } : current)), [])
	return useMemo(() => ({ ...state, show, hide }), [state, show, hide])
}

interface HighlightRegistry {
	set: (name: string, highlight: unknown) => void
	delete: (name: string) => void
}

/** Does nothing where the API is missing (before macOS 14.2): the count and the scrolling still work. */
function paint(all: Range[], active: Range | undefined) {
	const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights
	const Highlight = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
	if (!registry || !Highlight) return
	registry.delete('dibe-find')
	registry.delete('dibe-find-active')
	if (all.length) registry.set('dibe-find', new Highlight(...all.filter((range) => range !== active)))
	if (active) registry.set('dibe-find-active', new Highlight(active))
}

export function FindScope({
	children,
	control,
	onReveal,
	className,
}: {
	children: ReactNode
	control?: FindControl
	/** The view is about to move to a match: whatever follows new text should let go. */
	onReveal?: () => void
	className?: string
}) {
	const own = useFindControl()
	const { open, request, show, hide } = control ?? own
	const rootRef = useRef<HTMLDivElement>(null)
	const inputRef = useRef<HTMLInputElement>(null)
	const [source, setSource] = useState<FindSource | null>(null)
	const [query, setQuery] = useState('')
	const [active, setActive] = useState(0)
	/** Bumped when what is on the page changes. */
	const [page, setPage] = useState(0)
	/** Set by a new query or a step, so only those move the view: text arriving never does. */
	const move = useRef(false)
	const onRevealRef = useRef(onReveal)
	onRevealRef.current = onReveal

	const rows = useMemo(() => (open && source ? matchRows(source.lines, query) : null), [open, source, query])
	const [domCount, setDomCount] = useState(0)
	const count = rows ? rows.length : domCount
	const current = count ? Math.min(active, count - 1) : 0

	const step = useCallback(
		(by: 1 | -1) => {
			if (!count) return
			move.current = true
			setActive((current + by + count) % count)
		},
		[count, current],
	)

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (!(event.metaKey || event.ctrlKey) || event.altKey) return
			// The physical key: on a Hebrew layout the F key types "כ".
			if (event.code === 'KeyF' && !event.shiftKey) {
				event.preventDefault() // Windows' WebView has a find of its own, which sees only the rows on the page.
				show()
			} else if (event.code === 'KeyG' && open) {
				event.preventDefault()
				step(event.shiftKey ? -1 : 1)
			}
		}
		window.addEventListener('keydown', onKeyDown, true)
		return () => window.removeEventListener('keydown', onKeyDown, true)
	}, [open, show, step])

	useEffect(() => {
		if (!open) return
		inputRef.current?.focus()
		inputRef.current?.select()
	}, [open, request])

	useEffect(() => {
		const root = rootRef.current
		if (!open || !root) return
		const observer = new MutationObserver((records) => {
			// The bar's own counter changing is not the page changing.
			if (records.some((record) => !(record.target instanceof Element ? record.target : record.target.parentElement)?.closest('[data-find-skip]')))
				setPage((value) => value + 1)
		})
		observer.observe(root, { childList: true, subtree: true, characterData: true })
		return () => observer.disconnect()
	}, [open])

	useEffect(() => {
		const root = rootRef.current
		if (!open || !root) {
			paint([], undefined)
			return
		}
		let ranges: Range[]
		let target: Range | undefined
		if (rows) {
			const match = rows[current]
			ranges = []
			for (const element of root.querySelectorAll<HTMLElement>('[data-find-row]')) {
				const found = domMatches(element, query)
				if (match && Number(element.dataset.findRow) === match.row) target = found[match.occurrence]
				ranges.push(...found)
			}
		} else {
			ranges = domMatches(root, query)
			setDomCount(ranges.length)
			target = ranges[Math.min(active, ranges.length - 1)]
		}
		paint(ranges, target)

		// One chance per query or step, taken whether or not there is a match to move to.
		if (!move.current) return
		move.current = false
		if (rows) {
			const match = rows[current]
			if (!match) return
			onRevealRef.current?.()
			// The row may not be on the page yet; its arrival repaints, without moving again.
			source?.scrollToRow(match.row)
		} else if (target) {
			onRevealRef.current?.()
			target.startContainer.parentElement?.scrollIntoView?.({ block: 'center' })
		}
	}, [open, query, active, current, page, rows, source])

	useEffect(() => () => paint([], undefined), [])

	return (
		<SourceContext.Provider value={setSource}>
			<div ref={rootRef} className={cn('relative flex min-h-0 flex-1 flex-col', className)}>
				{open && (
					// No entrance: it is opened from the keyboard, over and over. It takes its own row rather
					// than floating: over a short transcript it would hide lines that cannot be scrolled out.
					<div
						role="search"
						data-find-skip
						className="glass-strong me-3 my-1.5 flex h-10 max-w-[calc(100%-1.5rem)] shrink-0 items-center gap-1 self-end rounded-full border ps-4 pe-1">
						<input
							ref={inputRef}
							type="search"
							dir="auto"
							autoComplete="off"
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
							value={query}
							placeholder={m.searchTranscript()}
							aria-label={m.searchTranscript()}
							onChange={(event) => {
								move.current = true
								setActive(0)
								setQuery(event.target.value)
							}}
							onKeyDown={(event) => {
								if (event.key === 'Escape') hide()
								else if (event.key === 'Enter' && !event.nativeEvent.isComposing) step(event.shiftKey ? -1 : 1)
								else return
								event.preventDefault()
								event.stopPropagation()
							}}
							className="h-8 w-44 min-w-0 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none [&::-webkit-search-cancel-button]:hidden"
						/>
						<span role="status" className="shrink-0 text-xs text-muted-foreground tabular-nums">
							{query && (count ? <bdi dir="ltr">{`${current + 1}/${count}`}</bdi> : m.noMatches())}
						</span>
						<Button variant="ghost" size="iconSm" onClick={() => step(-1)} disabled={!count} aria-label={m.findPrevious()} className="rounded-full">
							<ChevronUp className="h-4 w-4" />
						</Button>
						<Button variant="ghost" size="iconSm" onClick={() => step(1)} disabled={!count} aria-label={m.findNext()} className="rounded-full">
							<ChevronDown className="h-4 w-4" />
						</Button>
						<Button variant="ghost" size="iconSm" onClick={hide} aria-label={m.modalClose()} className="rounded-full">
							<X className="h-4 w-4" />
						</Button>
					</div>
				)}
				{children}
			</div>
		</SourceContext.Provider>
	)
}
