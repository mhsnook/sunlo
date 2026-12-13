import { createFileRoute, Outlet } from '@tanstack/react-router'
import { preloadCoachData } from '@/features/coach/preload'

// Open to visitors: the coach page signs one in anonymously when they send
// their first message (useCoach).
export const Route = createFileRoute('/coach')({
	loader: ({ context: { auth } }) => preloadCoachData(auth.userId),
	component: () => <Outlet />,
})
