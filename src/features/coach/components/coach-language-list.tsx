import { Link } from '@tanstack/react-router'
import { useDecks } from '@/features/deck/hooks'
import { useLanguagesWithPhrases } from '@/features/languages/hooks'

const tileClass =
	'bg-card hover:border-primary-400 focus-visible:ring-ring block w-full cursor-pointer rounded-2xl border p-4 text-start focus-visible:ring-2 focus-visible:outline-hidden'

/**
 * The languages the coach can work on, the learner's own decks first. With
 * `onPick` each tile is a button; without it, a link to that language's page.
 */
export function CoachLanguageList({
	onPick,
}: {
	onPick?: (lang: string) => void
}) {
	const { data: decks } = useDecks()
	const { data: languages } = useLanguagesWithPhrases()
	const deckLangs = new Set(
		(decks ?? []).filter((d) => !d.archived).map((d) => d.lang)
	)
	const ranked = (languages ?? []).toSorted(
		(a, b) =>
			Number(deckLangs.has(b.lang)) - Number(deckLangs.has(a.lang)) ||
			b.phrases_to_learn - a.phrases_to_learn
	)

	return (
		<ul
			data-testid="coach-language-list"
			className="grid grid-cols-1 gap-2 @md:grid-cols-2"
		>
			{ranked.map((language) => {
				const label = (
					<>
						<span className="block font-semibold">{language.name}</span>
						<span className="text-muted-foreground text-sm">
							{deckLangs.has(language.lang) ? 'Your deck · ' : ''}
							{language.phrases_to_learn} phrases in the library
						</span>
					</>
				)
				return (
					<li key={language.lang} data-key={language.lang}>
						{onPick ? (
							<button
								type="button"
								data-testid="coach-language-button"
								className={tileClass}
								onClick={() => onPick(language.lang)}
							>
								{label}
							</button>
						) : (
							<Link
								to="/coach/$lang"
								params={{ lang: language.lang }}
								data-testid="coach-language-link"
								className={tileClass}
							>
								{label}
							</Link>
						)}
					</li>
				)
			})}
		</ul>
	)
}
