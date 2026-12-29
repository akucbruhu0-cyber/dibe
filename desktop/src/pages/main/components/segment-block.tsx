import { motion } from 'framer-motion'
import { Play } from 'lucide-react'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '~/lib/style'
import { formatTimestamp, type Segment, type SpeakerNames } from '~/lib/transcript'
import { m } from '~/paraglide/messages.js'
import { textSizeClass, type TranscriptViewOptions } from '../hooks/use-transcript-view'
import { PLAYER_SEEK_EVENT } from './player-bar'
import { SpeakerLabel } from './speaker-label'

/** Segment timestamps are centiseconds (see `formatTimestamp` / `asJson` in lib/transcript). */
export const CENTISECONDS_PER_SECOND = 100

/** Where an edit should put the caret when the editor opens. */
export type CaretIntent = { start: number; end: number } | 'start' | 'end'

export interface EditTarget {
	index: number
	caret: CaretIntent
}

/**
 * Character offset inside `element` for a viewport point — this is what makes a click land the caret
 * where the pointer is instead of at the end of the line.
 */
function offsetFromPoint(element: HTMLElement, x: number, y: number): number | null {
	const document_ = element.ownerDocument
	let container: Node | null = null
	let offset = 0
	// caretRangeFromPoint is the WebKit/Chromium spelling, caretPositionFromPoint the standard one.
	const legacy = (document_ as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint
	if (legacy) {
		const range = legacy.call(document_, x, y)
		if (range) {
			container = range.startContainer
			offset = range.startOffset
		}
	} else if (document_.caretPositionFromPoint) {
		const position = document_.caretPositionFromPoint(x, y)
		if (position) {
			container = position.offsetNode
			offset = position.offset
		}
	}
	if (!container || !element.contains(container)) return null
	const measure = document_.createRange()
	measure.selectNodeContents(element)
	try {
		measure.setEnd(container, offset)
	} catch {
		return null
	}
	return measure.toString().length
}

/** The selection the user dragged inside `element`, as offsets into its text. */
function selectionRangeIn(element: HTMLElement): { start: number; end: number } | null {
	const selection = element.ownerDocument.getSelection()
	if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
	const range = selection.getRangeAt(0)
	if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) return null
	const measure = element.ownerDocument.createRange()
	measure.selectNodeContents(element)
	try {
		measure.setEnd(range.startContainer, range.startOffset)
		const start = measure.toString().length
		measure.setEnd(range.endContainer, range.endOffset)
		const end = measure.toString().length
		return { start, end }
	} catch {
		return null
	}
}

interface SegmentEditorProps {
	initialText: string
	caret: CaretIntent
	textSizeClassName: string
	onCommit: (text: string, then?: 'next' | 'previous') => void
	onCancel: () => void
	onMove: (direction: 1 | -1, caret: CaretIntent) => void
}

/**
 * Mounted only while a line is being edited, so every edit starts from the segment's current text —
 * and the caret lands where the click did instead of at the end.
 */
function SegmentEditor({ initialText, caret, textSizeClassName, onCommit, onCancel, onMove }: SegmentEditorProps) {
	const textareaRef = useRef<HTMLTextAreaElement>(null)
	// Set once the edit ended, so the blur that follows a commit or a cancel does not commit again.
	const settledRef = useRef(false)
	const [draft, setDraft] = useState(initialText)

	useEffect(() => {
		const textarea = textareaRef.current
		if (!textarea) return
		const length = textarea.value.length
		const range = caret === 'start' ? { start: 0, end: 0 } : caret === 'end' ? { start: length, end: length } : caret
		textarea.focus({ preventScroll: true })
		textarea.setSelectionRange(Math.min(range.start, length), Math.min(range.end, length))
		return () => {
			// Closed from the outside (file switch, search): whatever blur follows must not commit.
			settledRef.current = true
		}
	}, [])

	// The editor grows with the text instead of scrolling inside a fixed box.
	useEffect(() => {
		const textarea = textareaRef.current
		if (!textarea) return
		textarea.style.height = 'auto'
		textarea.style.height = `${textarea.scrollHeight}px`
	}, [draft])

	function commit(then?: 'next' | 'previous') {
		if (settledRef.current) return
		settledRef.current = true
		const next = draft.trim()
		// An empty segment would be lost text, not an edit: fall back to what was there.
		if (next && next !== initialText) onCommit(next, then)
		else if (then) onMove(then === 'next' ? 1 : -1, then === 'next' ? 'start' : 'end')
		else onCancel()
	}

	function cancel() {
		if (settledRef.current) return
		settledRef.current = true
		onCancel()
	}

	function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
		const textarea = event.currentTarget
		if (event.key === 'Escape') {
			event.preventDefault()
			cancel()
			return
		}
		// Enter moves to the next line the way a list editor does; Shift+Enter breaks the line.
		if (event.key === 'Enter' && !event.shiftKey) {
			event.preventDefault()
			commit('next')
			return
		}
		if (event.key === 'Tab') {
			event.preventDefault()
			commit(event.shiftKey ? 'previous' : 'next')
			return
		}
		const atStart = textarea.selectionStart === 0 && textarea.selectionEnd === 0
		const atEnd = textarea.selectionStart === textarea.value.length && textarea.selectionEnd === textarea.value.length
		if (event.key === 'ArrowUp' && atStart) {
			event.preventDefault()
			commit('previous')
			return
		}
		if (event.key === 'ArrowDown' && atEnd) {
			event.preventDefault()
			commit('next')
		}
	}

	return (
		<textarea
			ref={textareaRef}
			value={draft}
			rows={1}
			autoComplete="off"
			autoCorrect="off"
			autoCapitalize="none"
			spellCheck={false}
			aria-label={m.editLine()}
			onChange={(event) => setDraft(event.target.value)}
			onBlur={() => commit()}
			onKeyDown={onKeyDown}
			className={cn(
				'block w-full resize-none overflow-hidden rounded-md border-0 bg-transparent p-0 text-foreground outline-none focus:outline-none focus:ring-0',
				textSizeClassName,
			)}
		/>
	)
}

interface SegmentBlockProps {
	segment: Segment
	/** index inside `job.segments` — search filtering means it is not the render index */
	index: number
	animate: boolean
	editable: boolean
	editing: EditTarget | null
	active: boolean
	options: TranscriptViewOptions
	speakerNames?: SpeakerNames
	/** Every speaker index the transcript knows, so a line can be moved to one of them. */
	speakers: number[]
	onStartEdit: (index: number, caret: CaretIntent) => void
	onCancel: () => void
	onCommit: (index: number, text: string, then?: 'next' | 'previous') => void
	onMove: (index: number, direction: 1 | -1, caret: CaretIntent) => void
	onRenameSpeaker: (speaker: number, name: string) => void
	onAssignSpeaker: (index: number, speaker: number) => void
}

/** One line of the transcript: its time, its speaker and its text, which becomes an editor on a click. */
export const SegmentBlock = memo(function SegmentBlock({
	segment,
	index,
	animate,
	editable,
	editing,
	active,
	options,
	speakerNames,
	speakers,
	onStartEdit,
	onCancel,
	onCommit,
	onMove,
	onRenameSpeaker,
	onAssignSpeaker,
}: SegmentBlockProps) {
	const textRef = useRef<HTMLSpanElement>(null)

	const text = segment.text.trim()
	const isEditing = editing !== null

	const beginEditFromPointer = useCallback(
		(event: React.MouseEvent) => {
			if (!editable || isEditing) return
			const node = textRef.current
			if (!node) return
			// A drag-selection carries into the editor; a plain click drops the caret where it landed.
			const selected = selectionRangeIn(node)
			const at = selected ?? offsetFromPoint(node, event.clientX, event.clientY)
			onStartEdit(index, typeof at === 'number' ? { start: at, end: at } : (at ?? 'end'))
		},
		[editable, index, isEditing, onStartEdit],
	)

	const seek = useCallback(() => {
		window.dispatchEvent(new CustomEvent(PLAYER_SEEK_EVENT, { detail: { seconds: segment.start / CENTISECONDS_PER_SECOND } }))
	}, [segment.start])

	const timestamp = formatTimestamp(segment.start, false, '', false)

	return (
		<motion.div
			data-segment-index={index}
			initial={animate ? { opacity: 0, y: 4 } : false}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.15, ease: 'easeOut' }}
			className={cn(
				'group relative -mx-3 flex gap-3 rounded-xl px-3 py-2 transition-colors duration-150',
				!active && editable && !isEditing && 'hover:bg-muted/40',
			)}>
			{/*
			 * The line being spoken gets a wash that fades out along the text instead of a block of
			 * colour with a hard edge — it reads as lighting rather than selection, and it can cross-fade.
			 */}
			<span
				aria-hidden
				className={cn(
					'pointer-events-none absolute inset-0 rounded-xl bg-gradient-to-r from-foreground/[0.07] via-foreground/[0.04] to-transparent transition-opacity duration-500 ease-out rtl:bg-gradient-to-l',
					active ? 'opacity-100' : 'opacity-0',
				)}
			/>

			{/* Gutter: the timestamp doubles as the play button, so playing a line is one click. */}
			<button
				type="button"
				onClick={seek}
				aria-label={m.playFromHere()}
				title={timestamp}
				className={cn(
					'group/play relative z-10 mt-[3px] flex h-5 shrink-0 cursor-pointer items-center justify-end rounded-sm font-mono text-[11px] tracking-tight tabular-nums transition-colors duration-150 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/80',
					options.showTimestamps ? 'w-[52px]' : 'w-4',
					active ? 'text-primary-strong' : 'text-muted-foreground hover:text-foreground',
				)}>
				{options.showTimestamps && <span className="transition-opacity duration-150 group-hover/play:opacity-0">{timestamp}</span>}
				<Play
					aria-hidden
					className={cn(
						'h-3 w-3 fill-current transition-opacity duration-150',
						options.showTimestamps ? 'absolute end-0 opacity-0 group-hover/play:opacity-100' : 'opacity-0 group-hover:opacity-100',
					)}
				/>
			</button>

			<div className="relative min-w-0 flex-1">
				{options.showSpeakers && (
					<SpeakerLabel
						speaker={segment.speaker}
						speakers={speakers}
						speakerNames={speakerNames}
						editable={editable}
						onRename={onRenameSpeaker}
						onAssign={(speaker) => onAssignSpeaker(index, speaker)}
					/>
				)}

				{editing ? (
					<SegmentEditor
						initialText={text}
						caret={editing.caret}
						textSizeClassName={textSizeClass[options.textSize]}
						onCommit={(next, then) => onCommit(index, next, then)}
						onCancel={onCancel}
						onMove={(direction, caret) => onMove(index, direction, caret)}
					/>
				) : (
					<span
						ref={textRef}
						data-find-row={index}
						role={editable ? 'textbox' : undefined}
						tabIndex={editable ? 0 : undefined}
						onClick={editable ? beginEditFromPointer : undefined}
						onKeyDown={(event) => {
							if (!editable) return
							if (event.key === 'Enter') {
								event.preventDefault()
								onStartEdit(index, 'end')
							}
						}}
						className={cn(
							'block whitespace-pre-wrap text-justify text-foreground',
							textSizeClass[options.textSize],
							editable && 'cursor-text rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
						)}>
						{text}
					</span>
				)}
			</div>
		</motion.div>
	)
})
