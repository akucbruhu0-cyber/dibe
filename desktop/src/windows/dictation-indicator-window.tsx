import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { AlertTriangle, Check } from 'lucide-react'
import { useEffect, useLayoutEffect, useState } from 'react'
import { m } from '~/paraglide/messages.js'
import logoUrl from '../../../design/logo.svg?url'
import { getDictationIndicatorState, type DictationIndicatorState } from '~/lib/dictation-indicator'
import { SparkIcon } from '~/components/spark-icon'

export default function DictationIndicatorWindow() {
	const [state, setState] = useState<DictationIndicatorState>({ sessionId: 0, status: 'recording' })

	useLayoutEffect(() => {
		document.title = m.appTitle()
		document.documentElement.classList.add('dictation-indicator-window')

		return () => document.documentElement.classList.remove('dictation-indicator-window')
	}, [])

	useEffect(() => {
		invoke('dictation_indicator_ready').catch(console.error)
		getDictationIndicatorState()
			.then((initialState) => {
				if (initialState) setState(initialState)
			})
			.catch(console.error)
		const unlisten = listen<DictationIndicatorState>('dictation-indicator-state', ({ payload }) => setState(payload))
		return () => {
			unlisten.then((stop) => stop())
		}
	}, [])

	const content = {
		recording: {
			icon: <span data-pulse="" className="live-dot block h-2.5 w-2.5" />,
			label: m.dictationIndicatorListening(),
		},
		transcribing: { icon: <SparkIcon className="h-4 w-4 motion-safe:animate-pulse" />, label: m.dictationIndicatorTranscribing() },
		completed: {
			icon: <Check className="h-4 w-4 text-[#8fd9a2]" />,
			label: state.output === 'type' ? m.dictationIndicatorInserted() : m.dictationIndicatorCopied(),
		},
		// Red is recording: an error is the spark on ink.
		error: { icon: <AlertTriangle className="h-4 w-4 text-spark" />, label: state.message || m.dictationIndicatorError() },
	}[state.status]

	return (
		<div className="flex h-screen w-screen items-center justify-center p-2">
			<div className="flex h-12 min-w-56 max-w-full items-center gap-2.5 rounded-full border border-white/10 bg-[#0f2418] px-3.5 font-display text-sm font-medium text-[#e6f3e9] shadow-[0_10px_28px_rgba(15,36,24,0.3)]">
				<img src={logoUrl} alt="" className="h-6 w-6 shrink-0 rounded-full" />
				<span className="h-5 w-px bg-white/12" />
				<span className="shrink-0">{content.icon}</span>
				<span className="truncate">{content.label}</span>
			</div>
		</div>
	)
}
