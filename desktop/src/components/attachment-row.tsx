/**
 * The files the AI reads beside a recording, as chips with a button to add more. Quiet by the brand's
 * rules: nothing here is the AI working, so no glow and no spark; a failure is ink on a faint spark.
 */
import * as dialog from '@tauri-apps/plugin-dialog'
import { FileText, ImageIcon, Paperclip, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { ATTACHMENT_EXTENSIONS, attachmentKind, canRead, fileName, MAX_ATTACHMENT_MB } from '~/lib/ai/attachments'
import type { AiPlatform } from '~/lib/ai/config'
import {
	AttachmentRejected,
	attachToProject,
	detachFromProject,
	listAttached,
	listPending,
	onAttachmentsChanged,
	removePending,
	stagePending,
	type StoredAttachment,
} from '~/lib/attachment-store'
import { cn } from '~/lib/style'
import { m } from '~/paraglide/messages.js'

function reason(error: unknown, name: string) {
	if (!(error instanceof AttachmentRejected)) return `${m.attachmentReadFailed({ name })}: ${String(error)}`
	return error.reason === 'too-large' ? m.attachmentTooLarge({ name, limit: String(MAX_ATTACHMENT_MB) }) : m.attachmentUnsupported({ name })
}

export function AttachmentRow({
	recordPath,
	platform,
	className,
}: {
	/** The saved project's record. Without one, the files wait for the recording that is running. */
	recordPath?: string
	platform: AiPlatform
	className?: string
}) {
	const [items, setItems] = useState<StoredAttachment[]>([])
	const [busy, setBusy] = useState(false)
	const [problem, setProblem] = useState('')

	useEffect(() => {
		let current = true
		const load = () =>
			void (recordPath ? listAttached(recordPath) : listPending())
				.then((list) => current && setItems(list))
				.catch((error) => console.warn('could not list attachments:', error))
		setItems([])
		setProblem('')
		load()
		const stop = onAttachmentsChanged(load)
		return () => {
			current = false
			stop()
		}
	}, [recordPath])

	async function add() {
		const picked = await dialog.open({ multiple: true, filters: [{ name: m.attachFiles(), extensions: ATTACHMENT_EXTENSIONS }] })
		if (!picked) return
		setBusy(true)
		setProblem('')
		try {
			// One bad file is named and does not stop the rest.
			for (const path of Array.isArray(picked) ? picked : [picked]) {
				const kind = attachmentKind(path)
				try {
					if (kind && !canRead(platform, kind)) setProblem(m.attachmentPdfUnsupported())
					else if (recordPath) await attachToProject(recordPath, path)
					else await stagePending(path)
				} catch (error) {
					console.warn('could not attach:', error)
					setProblem(reason(error, fileName(path)))
				}
			}
		} finally {
			setBusy(false)
		}
	}

	const remove = (id: string) =>
		(recordPath ? detachFromProject(recordPath, id) : removePending(id)).catch((error) => setProblem(String(error)))

	return (
		<div data-find-skip className={cn('flex flex-wrap items-center gap-1.5 text-start', className)}>
			{items.map((item) => (
				<span
					key={item.id}
					className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/65 bg-mint-soft py-1 ps-2.5 pe-1 text-xs text-foreground">
					{item.mime.startsWith('image/') ? (
						<ImageIcon aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
					) : (
						<FileText aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
					)}
					{/* A file name is often Latin inside a Hebrew window: isolated, it keeps its own direction. */}
					<bdi className="max-w-[14rem] truncate">{item.name}</bdi>
					<button
						type="button"
						onClick={() => void remove(item.id)}
						aria-label={m.removeAttachment({ name: item.name })}
						className="cursor-pointer rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground">
						<X aria-hidden className="h-3 w-3" />
					</button>
				</span>
			))}
			<Button
				type="button"
				variant="ghost"
				size="sm"
				onClick={() => void add()}
				disabled={busy}
				className="h-7 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground">
				{busy ? <Spinner className="h-3.5 w-3.5" /> : <Paperclip aria-hidden className="h-3.5 w-3.5" />}
				{m.attachFiles()}
			</Button>
			{problem && (
				<p role="alert" className="w-full rounded-xl bg-error-surface px-3 py-1.5 text-xs text-foreground">
					{problem}
				</p>
			)}
		</div>
	)
}
