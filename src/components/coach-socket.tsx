import { lazy, Suspense, useState, useTransition } from 'react'
import { Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Loader } from '@/components/ui/loader'
import { toastError } from '@/components/ui/sonner'
import {
	loadCoach,
	preloadCoachData,
	preloadLibrary,
} from '@/features/coach/preload'
import { useAuth } from '@/lib/use-auth'
import { cn } from '@/lib/utils'

const CoachEmbed = lazy(() =>
	loadCoach().then((coach) => ({ default: coach.CoachEmbed }))
)

/**
 * A frame any page can show the coach in. It holds a short invitation until
 * the visitor opens it, and only then loads the coach's code and data.
 */
export function CoachSocket({ className }: { className?: string }) {
	const { userId } = useAuth()
	const [opened, setOpened] = useState(false)
	const [opening, startOpening] = useTransition()

	const open = () =>
		startOpening(async () => {
			void loadCoach()
			void preloadLibrary()
			try {
				await preloadCoachData(userId)
				setOpened(true)
			} catch (error) {
				console.error('coach: could not open', error)
				toastError(
					"Couldn't open the coach. Check your connection and try again."
				)
			}
		})

	return (
		<div
			data-testid="coach-socket"
			className={cn(
				'bg-background text-foreground overflow-hidden rounded border',
				className
			)}
		>
			{opened ? (
				<Suspense fallback={<Loader />}>
					<CoachEmbed />
				</Suspense>
			) : (
				<div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
					<Sparkles className="text-primary-600 size-8" aria-hidden />
					<p className="max-w-md text-lg text-balance">
						Tell the coach what you want to say, and it finds the phrases and
						builds your deck with you.
					</p>
					<Button
						data-testid="coach-socket-open"
						disabled={opening}
						onPointerEnter={() => void loadCoach()}
						onFocus={() => void loadCoach()}
						onClick={open}
					>
						{opening ? 'Opening…' : 'Talk to the coach'}
					</Button>
				</div>
			)}
		</div>
	)
}
