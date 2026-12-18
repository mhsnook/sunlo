import { createClient } from '@supabase/supabase-js'
import type { ActorConfig } from '@scenetest/scenes'
import type { Page } from 'playwright'

/**
 * An actor's `warmup`: signs the actor in through the auth API and stores the
 * session where the app looks for it. scenetest runs a warmup once per actor
 * and starts each of that actor's scenes from the stored state, so a scene
 * opens its first page already signed in.
 *
 * Every scene of one actor shares that one session. A scene that signs out
 * must use a signed-out role and the `login` macro, which makes a session of
 * its own. A password change ends every other session of the user, so that
 * scene needs a user of its own (`disposable-user`).
 */
export async function signedIn(page: Page, actor: ActorConfig) {
	const supabaseUrl = process.env.VITE_SUPABASE_URL ?? 'http://127.0.0.1:54321'
	const { auth } = createClient(
		supabaseUrl,
		process.env.VITE_SUPABASE_ANON_KEY!,
		{ auth: { persistSession: false, autoRefreshToken: false } }
	)
	const { data, error } = await auth.signInWithPassword({
		email: actor.email!,
		password: actor.password!,
	})
	if (error || !data.session)
		throw new Error(`could not sign in ${actor.email}: ${error?.message}`)

	// supabase-js names its storage key after the first label of the host.
	const sessionKey = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`
	// localStorage belongs to an origin, so the page has to be on the app's
	// origin first. A static file gets it there without starting the app.
	await page.goto('/favicon.ico')
	await page.evaluate(
		([key, session]) => localStorage.setItem(key, session),
		[sessionKey, JSON.stringify(data.session)]
	)
}
