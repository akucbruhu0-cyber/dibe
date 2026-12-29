/**
 * What the paired desktop says it can do, and the language picked from it.
 *
 * The two belong together: a language is only valid for the model the desktop
 * has loaded, so a new answer can drop the saved choice.
 */
import { useCallback, useEffect, useState } from 'react'

import { fetchCapabilities, LANG_KEY, type Capabilities, type HandoffError, type Peer } from '~/lib/handoff'

export function useCapabilities(peer: Peer | null, secure: boolean) {
	const [lang, setLang] = useState('')
	// What the desktop says it can do. Never assumed locally.
	const [capabilities, setCapabilities] = useState<Capabilities | null>(null)
	const [capabilitiesError, setCapabilitiesError] = useState<HandoffError | null>(null)
	const [capabilitiesLoading, setCapabilitiesLoading] = useState(false)

	useEffect(() => {
		try {
			setLang(localStorage.getItem(LANG_KEY) ?? '')
		} catch {
			/* private mode */
		}
	}, [])

	const refreshCapabilities = useCallback(async (target: Peer) => {
		setCapabilitiesLoading(true)
		setCapabilitiesError(null)
		const result = await fetchCapabilities(target)
		if (result.type === 'error') {
			setCapabilities(null)
			setCapabilitiesError(result)
		} else {
			setCapabilities(result)
			// A language saved from an earlier model may not exist on this one.
			setLang((current) => {
				if (!current) return current
				if (result.languages.includes(current)) return current
				try {
					localStorage.removeItem(LANG_KEY)
				} catch {
					/* private mode */
				}
				return ''
			})
		}
		setCapabilitiesLoading(false)
	}, [])

	useEffect(() => {
		if (!peer || !secure) return
		void refreshCapabilities(peer)
	}, [peer, secure, refreshCapabilities])

	const forgetCapabilities = useCallback(() => {
		setCapabilities(null)
		setCapabilitiesError(null)
	}, [])

	const onLangChange = useCallback((value: string) => {
		setLang(value)
		try {
			if (value) localStorage.setItem(LANG_KEY, value)
			else localStorage.removeItem(LANG_KEY)
		} catch {
			/* private mode */
		}
	}, [])

	return { capabilities, capabilitiesError, capabilitiesLoading, refreshCapabilities, forgetCapabilities, lang, onLangChange }
}
