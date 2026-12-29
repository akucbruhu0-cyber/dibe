import { useState } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '~/components/ui/dialog'
import { Label } from '~/components/ui/label'
import { NativeSelect } from '~/components/ui/native-select'
import { Spinner } from '~/components/ui/spinner'
import { Textarea } from '~/components/ui/textarea'
import { SparkIcon } from '~/components/spark-icon'
import { VISUAL_KINDS, type VisualKind } from '~/lib/ai'
import { useSession } from '../session'
import type { Job } from '../hooks/use-transcribe-queue'

const KIND_LABELS: Record<VisualKind, () => string> = {
	table: m.visualKindTable,
	bar: m.visualKindBar,
	pie: m.visualKindPie,
	flow: m.visualKindFlow,
	timeline: m.visualKindTimeline,
	tree: m.visualKindTree,
}

/**
 * "Add a chart": the user picks the kind and says what it should show. No score applies (they asked),
 * but the data must still be there: when it isn't, the dialog says so and the summary stays as it was.
 */
export function AddVisualDialog({ job }: { job: Job }) {
	const { summaries } = useSession()
	const [open, setOpen] = useState(false)
	const [kind, setKind] = useState<VisualKind>('bar')
	const [request, setRequest] = useState('')
	const [busy, setBusy] = useState(false)
	const [noData, setNoData] = useState(false)

	async function create() {
		if (!request.trim() || busy) return
		setBusy(true)
		setNoData(false)
		const result = await summaries.addVisual(job, kind, request.trim())
		setBusy(false)
		if (result === 'added') {
			setOpen(false)
			setRequest('')
		} else if (result === 'no-data') setNoData(true)
		else toast.error(m.addVisualFailed(), { position: 'bottom-center' })
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (busy) return
				setOpen(next)
				setNoData(false)
			}}>
			<DialogTrigger asChild>
				<Button variant="ghost" size="sm" className="mt-4 h-8 rounded-full px-3 text-xs text-muted-foreground hover:text-foreground">
					<SparkIcon className="h-3.5 w-3.5" />
					{m.addVisual()}
				</Button>
			</DialogTrigger>
			<DialogContent className="max-w-md rounded-2xl p-6">
				<DialogHeader>
					<DialogTitle className="text-lg font-semibold">{m.addVisualTitle()}</DialogTitle>
				</DialogHeader>
				<form
					className="space-y-4 pt-2"
					onSubmit={(event) => {
						event.preventDefault()
						void create()
					}}>
					<div className="space-y-1.5">
						<Label htmlFor="add-visual-kind">{m.addVisualKind()}</Label>
						<NativeSelect id="add-visual-kind" value={kind} onChange={(event) => setKind(event.target.value as VisualKind)} disabled={busy}>
							{VISUAL_KINDS.map((value) => (
								<option key={value} value={value}>
									{KIND_LABELS[value]()}
								</option>
							))}
						</NativeSelect>
					</div>
					<div className="space-y-1.5">
						<Label htmlFor="add-visual-request">{m.addVisualRequest()}</Label>
						<Textarea
							id="add-visual-request"
							value={request}
							onChange={(event) => setRequest(event.target.value)}
							placeholder={m.addVisualRequestPlaceholder()}
							disabled={busy}
							className="min-h-[88px] text-sm"
						/>
					</div>
					{noData && (
						<p role="alert" className="rounded-xl bg-error-surface px-4 py-2.5 text-sm text-foreground">
							{m.addVisualNoData()}
						</p>
					)}
					<Button type="submit" disabled={!request.trim() || busy} className="w-full">
						{busy ? <Spinner className="h-4 w-4" /> : m.addVisualCreate()}
					</Button>
				</form>
			</DialogContent>
		</Dialog>
	)
}
