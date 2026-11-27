import { platform } from '@tauri-apps/plugin-os'
import { AnimatePresence, motion } from 'framer-motion'
import { Check, ChevronDown, Download, NotebookPen, Pencil, PilcrowLeft, PilcrowRight, Plus, Search, Settings2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { m } from '~/paraglide/messages.js'
import { usePreferenceProvider } from '~/providers/preference'
import { Button } from '~/components/ui/button'
import ResummarizeDialog from '~/components/resummarize-dialog'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import { Spinner } from '~/components/ui/spinner'
import { Switch } from '~/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { cn } from '~/lib/style'
import type { Attachment } from '~/lib/ai'
import type { TextFormat } from '~/components/format-select'
import type { Job } from '../hooks/use-transcribe-queue'
import { canEditTranscript, type TranscriptTab, type TranscriptTextSize, type TranscriptViewOptions } from '../hooks/use-transcript-view'
import { useTranscriptExport } from '../hooks/use-transcript-export'
import TranscriptExportDialog from './transcript-export-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '~/components/ui/dropdown-menu'
import { useSession } from '../session'
import { SparkIcon } from '~/components/spark-icon'

const isMacOS = platform() === 'macos'

const TEXT_SIZES: { value: TranscriptTextSize; label: () => string }[] = [
	{ value: 'sm', label: () => m.textSizeSmall() },
	{ value: 'md', label: () => m.textSizeMedium() },
	{ value: 'lg', label: () => m.textSizeLarge() },
]

/** Reading controls for the transcript: type scale, timestamps, speaker labels. */
function ViewOptions({ options }: { options: TranscriptViewOptions }) {
	// Direction belongs to the reading view too, even though it is stored with the other preferences.
	const preference = usePreferenceProvider()

	return (
		<Popover>
			<Tooltip>
				<TooltipTrigger asChild>
					<PopoverTrigger asChild>
						<Button variant="ghost" size="sm" className="rounded-full px-3 text-[13px] font-medium" aria-label={m.viewOptions()}>
							<Settings2 className="h-3.5 w-3.5" />
						</Button>
					</PopoverTrigger>
				</TooltipTrigger>
				<TooltipContent>{m.viewOptions()}</TooltipContent>
			</Tooltip>
			<PopoverContent align="end" className="w-64 rounded-2xl p-4">
				<p className="mb-2 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">{m.viewOptions()}</p>
				<div className="space-y-3">
					<div className="space-y-1.5">
						<span className="text-sm text-foreground">{m.textSize()}</span>
						<div className="inline-flex w-full items-center gap-1 rounded-full border border-border bg-muted/50 p-1">
							{TEXT_SIZES.map((size) => (
								<button
									key={size.value}
									type="button"
									onClick={() => options.setTextSize(size.value)}
									className={cn(
										'flex-1 cursor-pointer rounded-full py-1 text-[12px] font-medium transition-colors duration-150',
										options.textSize === size.value
											? 'bg-card text-foreground shadow-hairline'
											: 'text-muted-foreground hover:text-foreground',
									)}>
									{size.label()}
								</button>
							))}
						</div>
					</div>
					<div className="flex items-center justify-between gap-4 border-t border-border pt-3">
						<span className="text-sm text-foreground">{m.textDirection()}</span>
						<div className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 p-1">
							{(['ltr', 'rtl'] as const).map((value) => (
								<button
									key={value}
									type="button"
									aria-label={value.toUpperCase()}
									aria-pressed={preference.textAreaDirection === value}
									onClick={() => preference.setTextAreaDirection(value)}
									className={cn(
										'flex h-6 w-8 cursor-pointer items-center justify-center rounded-full transition-colors duration-150',
										preference.textAreaDirection === value
											? 'bg-card text-foreground shadow-hairline'
											: 'text-muted-foreground hover:text-foreground',
									)}>
									{value === 'ltr' ? <PilcrowRight className="h-3.5 w-3.5" /> : <PilcrowLeft className="h-3.5 w-3.5" />}
								</button>
							))}
						</div>
					</div>

					<div className="flex items-center justify-between gap-4">
						<span className="text-sm text-foreground">{m.showTimestamps()}</span>
						<Switch checked={options.showTimestamps} onCheckedChange={options.setShowTimestamps} />
					</div>
					<div className="flex items-center justify-between gap-4">
						<span className="text-sm text-foreground">{m.showSpeakers()}</span>
						<Switch checked={options.showSpeakers} onCheckedChange={options.setShowSpeakers} />
					</div>
				</div>
			</PopoverContent>
		</Popover>
	)
}

/**
 * Transcript or summary, always in view once a summary exists (or is being written): the two are
 * read side by side often enough that the switch must not hide in a menu.
 */
function ViewTabs({ job, tab, setTab }: { job: Job | null; tab: TranscriptTab; setTab: (tab: TranscriptTab) => void }) {
	const { summaries } = useSession()
	const summarizing = job ? Boolean(summaries.pending[job.id]) : false
	if (!job?.summary && !summarizing) return null
	return (
		<div role="tablist" className="me-1 inline-flex items-center gap-0.5 rounded-full border border-border bg-muted/50 p-0.5">
			{(['transcript', 'summary'] as const).map((value) => (
				<button
					key={value}
					type="button"
					role="tab"
					aria-selected={tab === value}
					onClick={() => setTab(value)}
					className={cn(
						'cursor-pointer rounded-full px-3 py-1 text-[12.5px] font-medium transition-colors duration-150',
						tab === value ? 'bg-card text-foreground shadow-hairline' : 'text-muted-foreground hover:text-foreground',
					)}>
					{value === 'transcript' ? m.segmentsTab() : m.summaryTab()}
				</button>
			))}
		</div>
	)
}

/**
 * Everything the AI step can do for the open transcript, behind one icon — same popover grammar as
 * the view options, so the toolbar keeps its shape whether or not a summary exists.
 */
function SummaryMenu({ job }: { job: Job | null }) {
	const { summaries } = useSession()
	const [open, setOpen] = useState(false)
	const [promptOpen, setPromptOpen] = useState(false)

	const summarizing = job ? Boolean(summaries.pending[job.id]) : false
	const summaryError = job ? summaries.errors[job.id] : undefined
	const hasSummary = Boolean(job?.summary)
	const hasText = (job?.segments.length ?? 0) > 0
	const canSummarize = summaries.enabled && hasText && job?.status !== 'running'
	const actionLabel = summarizing ? m.summarizeLoading() : summaryError ? m.retrySummary() : hasSummary ? m.regenerateSummary() : m.summarizeTranscript()

	// Nothing to offer: the feature is off in settings (a summary there is reached by its tab).
	if (!canSummarize) return null

	function run(prompt?: string, files?: Attachment[]) {
		setOpen(false)
		if (job) void summaries.summarize(job, prompt, files)
	}

	return (
		<>
			<Popover open={open} onOpenChange={setOpen}>
				<Tooltip>
					<TooltipTrigger asChild>
						<PopoverTrigger asChild>
							<Button variant="ghost" size="sm" className="rounded-full px-3 text-[13px] font-medium" aria-label={actionLabel}>
								{summarizing ? <Spinner className="h-3.5 w-3.5" /> : <NotebookPen className="h-3.5 w-3.5" />}
								{actionLabel}
							</Button>
						</PopoverTrigger>
					</TooltipTrigger>
					<TooltipContent>{actionLabel}</TooltipContent>
				</Tooltip>
				<PopoverContent align="end" className="w-64 rounded-2xl p-4">
					<p className="mb-2 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">{m.aiSection()}</p>

					<div className="space-y-3">
						<div className="space-y-0.5">
							{canSummarize && (
								<button
									type="button"
									disabled={summarizing}
									onClick={() => run()}
									className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-start text-sm text-foreground transition-colors duration-150 hover:bg-muted/70 disabled:pointer-events-none disabled:opacity-50">
									<SparkIcon className="h-3.5 w-3.5" />
									{summaryError ? m.retrySummary() : hasSummary ? m.regenerateSummary() : m.summarizeTranscript()}
								</button>
							)}
							{canSummarize && (
								<button
									type="button"
									disabled={summarizing}
									onClick={() => {
										setOpen(false)
										setPromptOpen(true)
									}}
									className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-start text-sm text-foreground transition-colors duration-150 hover:bg-muted/70 disabled:pointer-events-none disabled:opacity-50">
									<Pencil className="h-3.5 w-3.5 text-muted-foreground" />
									{m.customizeSummary()}
								</button>
							)}
							{summaryError && <p className="px-2 pt-1 text-xs text-destructive">{m.summaryFailed()}</p>}
						</div>
					</div>
				</PopoverContent>
			</Popover>

			<ResummarizeDialog open={promptOpen} onOpenChange={setPromptOpen} loading={summarizing} onSubmit={run} />
		</>
	)
}

export default function TranscriptToolbar({
	job,
	query,
	setQuery,
	options,
	tab,
	setTab,
	editing,
	setEditing,
}: {
	job: Job | null
	query: string
	setQuery: (value: string) => void
	options: TranscriptViewOptions
	tab: TranscriptTab
	setTab: (tab: TranscriptTab) => void
	/** The transcript is open as one editable document. */
	editing: boolean
	setEditing: (value: boolean) => void
}) {
	const { queue, startNew } = useSession()
	const preference = usePreferenceProvider()
	const [exportOpen, setExportOpen] = useState(false)
	const autoExport = preference.autoExport
	const exportOptions = preference.exportOptions
	// Each control changes one field of the stored object.
	const updateExport = (patch: Partial<typeof exportOptions>) => preference.setExportOptions({ ...exportOptions, ...patch })
	// A one-off override: the dialog opens on the transcript's own direction every time.
	const [exportDirection, setExportDirection] = useState(preference.textAreaDirection)
	const [searching, setSearching] = useState(false)
	const searchRef = useRef<HTMLInputElement>(null)
	const exporter = useTranscriptExport({
		enabled: exportOpen,
		direction: exportDirection,
		segments: job?.segments ?? [],
		summary: job?.summary,
		file: job ? { name: job.name, path: job.path } : null,
		format: exportOptions.format,
		content: exportOptions.content,
		showTimestamps: exportOptions.showTimestamps,
		showSpeakers: exportOptions.showSpeakers,
		speakerNames: job?.speakerNames,
		meeting: job?.meeting,
		thread: job?.thread,
		includeThread: exportOptions.includeThread,
	})

	useEffect(() => {
		if (exportOpen) setExportDirection(preference.textAreaDirection)
	}, [exportOpen, preference.textAreaDirection])

	useEffect(() => {
		if (!searching) return
		// The row animates in, so claim focus again once that frame has painted.
		const frame = requestAnimationFrame(() => searchRef.current?.focus())
		searchRef.current?.focus()
		return () => cancelAnimationFrame(frame)
	}, [searching])

	function openExport() {
		// The dialog reopens on the choices it was left with; only a saved choice that this
		// transcript cannot honour — a summary it does not have — is corrected.
		if (!job?.summary && exportOptions.content !== 'transcript') updateExport({ content: 'transcript' })
		setExportOpen(true)
	}

	function closeSearch() {
		setSearching(false)
		setQuery('')
	}

	async function saveExport() {
		if (await exporter.save()) setExportOpen(false)
	}

	const hasText = (job?.segments.length ?? 0) > 0
	const hasExportContent = hasText || Boolean(job?.summary)

	return (
		<>
			<div className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-1 border-b border-border/70 bg-card/75 px-4 backdrop-blur-[20px] backdrop-saturate-[1.6]">
				<AnimatePresence initial={false} mode="wait">
					{searching ? (
						<motion.div
							key="search"
							initial={{ opacity: 0, y: -4 }}
							animate={{ opacity: 1, y: 0 }}
							exit={{ opacity: 0, y: -4 }}
							transition={{ duration: 0.15, ease: 'easeOut' }}
							className="flex w-full items-center gap-2">
							<Search className="h-4 w-4 shrink-0 text-muted-foreground" />
							<input
								ref={searchRef}
								autoFocus
								autoComplete="off"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								onKeyDown={(event) => event.key === 'Escape' && closeSearch()}
								placeholder={m.searchTranscript()}
								className="h-9 w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
							/>
							<Button variant="ghost" size="iconSm" onClick={closeSearch} className="rounded-full">
								<X className="h-4 w-4" />
							</Button>
						</motion.div>
					) : (
						<motion.div
							key="actions"
							initial={{ opacity: 0, y: -4 }}
							animate={{ opacity: 1, y: 0 }}
							exit={{ opacity: 0, y: -4 }}
							transition={{ duration: 0.15, ease: 'easeOut' }}
							className="flex w-full items-center gap-1">
							<ViewTabs job={job} tab={tab} setTab={setTab} />
							{/* Clicking a line edits it too, but nothing on screen says so; this does. */}
							{job && tab === 'transcript' && hasText && canEditTranscript(job) && (
								<Button
									variant="ghost"
									size="sm"
									onClick={() => setEditing(!editing)}
									className={cn('rounded-full px-3 text-[13px] font-medium', editing && 'bg-muted text-foreground')}>
									{editing ? <Check className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
									{editing ? m.doneEditing() : m.editTranscript()}
								</Button>
							)}
							{queue.jobs.length > 1 ? (
								/* A batch: the same word, with everything that writes files behind it. */
								<DropdownMenu>
									<DropdownMenuTrigger asChild>
										<Button variant="ghost" size="sm" className="rounded-full px-3 text-[13px] font-medium">
											<Download className="h-3.5 w-3.5" />
											{m.exportDialogTitle()}
											<ChevronDown className="h-3 w-3 opacity-70" />
										</Button>
									</DropdownMenuTrigger>
									<DropdownMenuContent align="start" className="w-60">
										<DropdownMenuItem onClick={openExport} disabled={!hasExportContent}>
											{m.exportThisTranscript()}
										</DropdownMenuItem>
										<DropdownMenuItem onClick={() => void queue.exportFinished()} disabled={queue.unexportedCount === 0}>
											{m.exportAllFinished({ count: String(queue.unexportedCount) })}
										</DropdownMenuItem>
										<DropdownMenuSeparator />
										<DropdownMenuItem
											onClick={() => window.dispatchEvent(new CustomEvent('vibe:open-settings', { detail: { scrollTo: 'auto-export' } }))}
											className="flex items-center justify-between gap-3">
											<span className="shrink-0 whitespace-nowrap">{m.autoExport()}</span>
											<span className="truncate text-[11px] text-muted-foreground">
												{autoExport.enabled
													? `${m.autoExportOn()} · ${autoExport.formats.map((format) => (format === 'normal' ? 'TXT' : format.toUpperCase())).join(', ')}`
													: m.autoExportOff()}
											</span>
										</DropdownMenuItem>
									</DropdownMenuContent>
								</DropdownMenu>
							) : (
								<Button
									variant="ghost"
									size="sm"
									onClick={openExport}
									disabled={!hasExportContent}
									className="rounded-full px-3 text-[13px] font-medium">
									<Download className="h-3.5 w-3.5" />
									{m.exportDialogTitle()}
								</Button>
							)}

							<Button
								variant="ghost"
								size="sm"
								onClick={() => setSearching(true)}
								disabled={!hasText}
								className="rounded-full px-3 text-[13px] font-medium">
								<Search className="h-3.5 w-3.5" />
							</Button>

							<SummaryMenu job={job} />

							<ViewOptions options={options} />

							<div className="ms-auto flex items-center gap-1">
								{queue.running && (
									<Button
										variant="ghost"
										size="sm"
										onClick={queue.cancelAll}
										disabled={queue.isAborting}
										className={cn('rounded-full px-3 text-[13px] font-medium text-muted-foreground hover:text-destructive')}>
										{queue.isAborting ? m.aborting() : m.cancel()}
									</Button>
								)}
								<Button variant="ghost" size="sm" onClick={startNew} className="rounded-full px-3 text-[13px] font-medium">
									<Plus className="h-3.5 w-3.5" />
									{m.newSession()}
								</Button>
							</div>
						</motion.div>
					)}
				</AnimatePresence>
			</div>
			<TranscriptExportDialog
				open={exportOpen}
				onOpenChange={setExportOpen}
				format={exportOptions.format}
				onFormatChange={(format: TextFormat) => updateExport({ format })}
				content={exportOptions.content}
				onContentChange={(content) => updateExport({ content })}
				hasSummary={Boolean(job?.summary)}
				showTimestamps={exportOptions.showTimestamps}
				onShowTimestampsChange={(showTimestamps) => updateExport({ showTimestamps })}
				showSpeakers={exportOptions.showSpeakers}
				onShowSpeakersChange={(showSpeakers) => updateExport({ showSpeakers })}
				hasThread={Boolean(job?.thread?.length)}
				includeThread={exportOptions.includeThread}
				onIncludeThreadChange={(includeThread) => updateExport({ includeThread })}
				preview={exporter.preview}
				renderedPreview={exporter.renderedPreview}
				direction={exportDirection}
				onDirectionChange={setExportDirection}
				theme={exportOptions.theme}
				onThemeChange={(theme) => updateExport({ theme })}
				onCopy={exporter.copy}
				onSave={saveExport}
				onSendToNotes={isMacOS ? exporter.sendToNotes : undefined}
			/>
		</>
	)
}
