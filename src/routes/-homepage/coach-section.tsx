import { CoachSocket } from '@/components/coach-socket'

export function CoachSection() {
	return (
		<section
			data-testid="homepage-coach-section"
			className="bg-muted/40 px-4 py-16"
		>
			<div className="mx-auto flex max-w-6xl flex-col gap-8">
				<div className="text-center">
					<h2 className="mb-4 text-4xl font-bold text-balance md:text-5xl">
						Start with a conversation
					</h2>
					<p className="text-muted-foreground mx-auto max-w-2xl text-xl text-balance">
						Your coach asks what you want to be able to say, then builds a deck
						of real phrases for it.
					</p>
				</div>
				<CoachSocket className="h-[80svh] min-h-120 shadow-lg" />
			</div>
		</section>
	)
}
