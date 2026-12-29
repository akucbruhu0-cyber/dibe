import { useContext, useState } from 'react'
import { Spinner } from '~/components/ui/spinner'
import { m } from '~/paraglide/messages.js'
import { UpdaterContext, type UpdateCheck } from '~/providers/updater'

/** Looks for a new version when asked, and says what it found; an update found is one click away. */
export function UpdateCheckButton() {
	const { availableUpdate, checkNow, updateApp } = useContext(UpdaterContext)
	const [checking, setChecking] = useState(false)
	const [result, setResult] = useState<UpdateCheck>()

	async function check() {
		setChecking(true)
		setResult(await checkNow())
		setChecking(false)
	}

	return (
		<div className="px-2.5 pb-1">
			<button
				type="button"
				onClick={() => void (availableUpdate ? updateApp() : check())}
				disabled={checking}
				className="flex cursor-pointer items-center gap-1.5 rounded-md py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
				{checking && <Spinner className="h-3 w-3" />}
				{availableUpdate ? m.updateVersion() : m.checkForUpdates()}
			</button>
			<p role="status" className="text-[11px] text-muted-foreground empty:hidden">
				{!availableUpdate && result === 'latest' ? m.upToDate() : !availableUpdate && result === 'failed' ? m.updateCheckFailed() : ''}
			</p>
		</div>
	)
}
