import { createLazyFileRoute } from '@tanstack/react-router'
import { CoachLanguageList } from '@/features/coach/components/coach-language-list'

export const Route = createLazyFileRoute('/coach/')({
	component: CoachIndexPage,
})

function CoachIndexPage() {
	return (
		<div
			data-testid="coach-index-page"
			className="@container mx-auto flex w-full max-w-2xl flex-col gap-6 p-6"
		>
			<header className="flex flex-col gap-2">
				<h1 className="text-3xl font-bold">
					Which language are we working on?
				</h1>
				<p className="text-muted-foreground">
					Your coach finds phrases for the life you want to live in it, and
					builds your deck with you.
				</p>
			</header>
			<CoachLanguageList />
		</div>
	)
}
