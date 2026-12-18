import type { AnyRoute, AnyRouter } from '@tanstack/react-router'

// Admin pages and the design galleries: most visitors never open them.
const RARELY_OPENED =
	/^\/(_user\/admin|themes|components|microcopy|_user\/search\/test)(\/|$)/

const whenIdle = (run: () => void) =>
	'requestIdleCallback' in window
		? window.requestIdleCallback(run, { timeout: 10_000 })
		: setTimeout(run, 3_000)

function prefersLessData() {
	const connection = (
		navigator as {
			connection?: { saveData?: boolean; effectiveType?: string }
		}
	).connection
	return (
		connection?.saveData === true ||
		connection?.effectiveType === '2g' ||
		connection?.effectiveType === 'slow-2g'
	)
}

// One at a time: a burst would compete with the page's own data.
function loadEachChunk(router: AnyRouter) {
	const routes = (Object.values(router.routesById) as Array<AnyRoute>).filter(
		(route) => !RARELY_OPENED.test(route.id as string)
	)
	return routes.reduce(
		(earlier, route) =>
			earlier.then(() => router.loadRouteChunk(route)).catch(() => {}),
		Promise.resolve()
	)
}

/**
 * Fetches the app's route code once the first page has loaded and the browser
 * is idle, so a later navigation never waits on the network for its chunk.
 * Loaders do not run.
 */
export function warmRouteChunks(router: AnyRouter) {
	if (prefersLessData()) return
	// Idle alone is not enough: the browser is also idle while the first page
	// waits on the network.
	const stopWaiting = router.subscribe('onResolved', () => {
		stopWaiting()
		whenIdle(() => void loadEachChunk(router))
	})
}
