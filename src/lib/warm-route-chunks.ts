import type { AnyRoute, AnyRouter } from '@tanstack/react-router'

const whenIdle = (run: () => void) =>
	'requestIdleCallback' in window
		? window.requestIdleCallback(run, { timeout: 10_000 })
		: setTimeout(run, 3_000)

// One at a time: a burst would compete with the first page's data.
function loadEachChunk(router: AnyRouter) {
	const routes = Object.values(router.routesById) as Array<AnyRoute>
	return routes.reduce(
		(earlier, route) =>
			earlier.then(() => router.loadRouteChunk(route)).catch(() => {}),
		Promise.resolve()
	)
}

/**
 * Fetches every route's code once the first page is idle, so a later
 * navigation never waits on the network for its chunk. Loaders do not run.
 */
export function warmRouteChunks(router: AnyRouter) {
	const connection = (navigator as { connection?: { saveData?: boolean } })
		.connection
	if (connection?.saveData) return
	whenIdle(() => void loadEachChunk(router))
}
