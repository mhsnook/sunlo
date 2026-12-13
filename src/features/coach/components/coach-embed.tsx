import { useState } from 'react'
import { useAuth } from '@/lib/use-auth'
import { CoachLanguageList } from './coach-language-list'
import { CoachPage } from './coach-page'

/** The coach inside another page: it asks for a language, then shows the coach. */
export function CoachEmbed() {
	const { userId } = useAuth()
	const [lang, setLang] = useState<string | null>(null)

	if (lang) return <CoachPage lang={lang} uid={userId} className="h-full" />
	return (
		<div
			data-testid="coach-embed-languages"
			className="@container flex h-full flex-col gap-4 overflow-y-auto p-6"
		>
			<h3 className="text-2xl font-bold">Which language are we working on?</h3>
			<CoachLanguageList onPick={setLang} />
		</div>
	)
}
