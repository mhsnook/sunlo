import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createRouter } from '@tanstack/react-router'
import { QueryClientProvider } from '@tanstack/react-query'
// import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import { Loader } from '@/components/ui/loader'

import { AuthProvider } from '@/components/auth-context'
import { ThemeProvider } from '@/components/theme-provider'
import { ShowError } from '@/components/errors'

import { routeTree } from './routeTree.gen'
import Routes from './routes'

import '@/styles/globals.css'
import { Button } from '@/components/ui/button'
import { queryClient } from './lib/query-client'
import { authLifecycle } from './lib/auth-lifecycle'
import { warmRouteChunks } from './lib/warm-route-chunks'

// bootstrap phase: wire localStorage mirrors and (if logged in) hydrate from
// cache, synchronously — before React renders and before any collection syncs.
authLifecycle.registerPersistedMirrorsAtBootstrap()

// Create a new router instance
const router = createRouter({
	routeTree,
	context: {
		auth: undefined!, // we'll make this during render
		queryClient,
	},
	defaultViewTransition: true,
	defaultPreload: 'intent',
	defaultPreloadStaleTime: 300_000,
	defaultPendingComponent: () => (
		<Loader size={48} className="pb-40 opacity-50" />
	),
	defaultErrorComponent: ({ error, reset }) => (
		<ShowError show={!!error}>
			<p>Error: {error instanceof Error ? error.message : String(error)}</p>
			<Button variant="red-soft" onClick={() => reset()}>
				Refresh the page
			</Button>
		</ShowError>
	),
	defaultNotFoundComponent: () => (
		<ShowError>
			<p>404: Could not find that page</p>
			<p>
				Please check your URL and try again. Or refresh the page to continue.
			</p>
		</ShowError>
	),
})

warmRouteChunks(router)

// Register the router instance for type safety
declare module '@tanstack/react-router' {
	interface Register {
		router: typeof router
	}
}

const root = document.getElementById('root')
if (!root) throw new Error('No root element on the page')

createRoot(root).render(
	<StrictMode>
		<ThemeProvider defaultTheme="light" storageKey="vite-ui-theme">
			<QueryClientProvider client={queryClient}>
				<AuthProvider>
					<Routes router={router} />
				</AuthProvider>
				{/* <ReactQueryDevtools /> */}
			</QueryClientProvider>
		</ThemeProvider>
	</StrictMode>
)
