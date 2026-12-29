import * as dialog from '@tauri-apps/plugin-dialog'
import { ChevronRight, RotateCcw, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { cn } from '~/lib/style'
import { deleteFromTrash, listTrash, restoreFromTrash, TRASH_TTL_MS, type TrashEntry } from '~/lib/trash'
import { TRANSCRIPTS_CHANGED_EVENT, transcriptsFolder } from '~/lib/transcripts-store'

const HOUR_MS = 60 * 60 * 1000

function hoursLeft(entry: TrashEntry) {
	return Math.max(1, Math.ceil((entry.deletedAt.getTime() + TRASH_TTL_MS - Date.now()) / HOUR_MS))
}

/** Collapsible trash under Recents. Listing it is also what purges entries past their day, at start and after. */
export default function TrashList({ projectsPath }: { projectsPath: string | null }) {
	const [open, setOpen] = useState(false)
	const [entries, setEntries] = useState<TrashEntry[]>([])

	const refresh = useCallback(() => {
		void transcriptsFolder(projectsPath)
			.then(listTrash)
			.then(setEntries)
			.catch((error) => console.warn('failed to load the trash:', error))
	}, [projectsPath])

	useEffect(() => {
		refresh()
		// A delete anywhere lands here; a restore leaves.
		window.addEventListener(TRANSCRIPTS_CHANGED_EVENT, refresh)
		return () => window.removeEventListener(TRANSCRIPTS_CHANGED_EVENT, refresh)
	}, [refresh])

	async function restore(entry: TrashEntry) {
		if (!(await restoreFromTrash(entry.path, await transcriptsFolder(projectsPath)))) toast.error(m.trashRestoreFailed({ name: entry.name }))
		refresh()
	}

	async function deleteNow(entry: TrashEntry) {
		const confirmed = await dialog.ask(m.trashDeleteNowBody({ name: entry.name }), { title: m.trashDeleteNow(), kind: 'warning' })
		if (!confirmed) return
		await deleteFromTrash(entry.path)
		refresh()
	}

	return (
		<div className="shrink-0 px-2 pb-2">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen((value) => !value)}
				className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-[13px] font-medium text-foreground transition-colors duration-150 hover:bg-hover-fill">
				<Trash2 className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
				<span className="min-w-0 flex-1 truncate text-start">{m.trash()}</span>
				{entries.length > 0 && <span className="text-[11px] text-muted-foreground tabular-nums">{entries.length}</span>}
				<ChevronRight className={cn('h-3.5 w-3.5 text-muted-foreground transition-transform duration-150 rtl:-scale-x-100', open && 'rotate-90 rtl:-rotate-90')} />
			</button>
			{open && (
				<div className="max-h-56 overflow-y-auto">
					<p className="px-3 pb-1.5 text-[11px] text-muted-foreground">{entries.length ? m.trashHint() : m.trashEmpty()}</p>
					{entries.map((entry) => (
						<div key={entry.path} className="group flex items-center gap-1 rounded-lg px-3 py-1.5 hover:bg-hover-fill">
							<div className="min-w-0 flex-1">
								<p title={entry.name} className="truncate text-[13px] text-foreground">
									{entry.name}
								</p>
								<p className="truncate text-[11px] text-muted-foreground">{m.trashHoursLeft({ hours: String(hoursLeft(entry)) })}</p>
							</div>
							<button
								type="button"
								title={m.trashRestore()}
								aria-label={`${m.trashRestore()} ${entry.name}`}
								onClick={() => void restore(entry)}
								className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:text-foreground">
								<RotateCcw className="h-3.5 w-3.5" />
							</button>
							<button
								type="button"
								title={m.trashDeleteNow()}
								aria-label={`${m.trashDeleteNow()} ${entry.name}`}
								onClick={() => void deleteNow(entry)}
								className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:text-destructive">
								<X className="h-3.5 w-3.5" />
							</button>
						</div>
					))}
				</div>
			)}
		</div>
	)
}
