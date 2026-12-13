import { cn } from '@/lib/utils'
import { useCoach, useDeckMeter } from '../hooks'
import { CoachCanvas } from './coach-canvas'
import { CoachChat } from './coach-chat'

export function CoachPage({
	lang,
	uid,
	className,
}: {
	lang: string
	uid: string | null
	className?: string
}) {
	const deck = useDeckMeter(lang)
	const coach = useCoach(lang, uid, deck)

	return (
		<div
			data-testid="coach-page"
			data-lang={lang}
			className={cn('flex h-svh w-full flex-col lg:flex-row', className)}
		>
			<main className="@container min-h-0 flex-1 overflow-y-auto p-4 lg:p-10">
				<CoachCanvas
					coachKey={coach.pageKey}
					coachViews={coach.views}
					lang={lang}
					uid={uid}
					translationLang={coach.translationLang}
					deck={deck}
				/>
			</main>
			<aside className="bg-card h-1/2 min-h-0 border-t lg:h-full lg:w-md lg:border-s lg:border-t-0">
				<CoachChat
					coachKey={coach.pageKey}
					lang={lang}
					learnerName={coach.learnerName}
					deckSize={deck.size}
					log={coach.log}
					suggestions={coach.suggestions}
					offersAccount={coach.offersAccount}
					ready={coach.ready}
					started={coach.started}
					busy={coach.busy}
					guest={coach.guest}
					send={(text) => void coach.send(text)}
				/>
			</aside>
		</div>
	)
}
