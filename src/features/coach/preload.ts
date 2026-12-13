// The part of the coach an eager module may import: it holds no coach code,
// only the dynamic imports that fetch it.
import { languagesCollection } from '@/features/languages/collections'
import { authLifecycle } from '@/lib/auth-lifecycle'

export const loadCoach = () => import('./index')

export const preloadLibrary = () =>
	import('./library').then((library) => library.preloadLibrary())

/** Everything the coach reads at first render, for a signed-in learner or a visitor. */
export async function preloadCoachData(uid: string | null | undefined) {
	void preloadLibrary()
	await Promise.all([
		languagesCollection.preload(),
		uid ? authLifecycle.loadAllTheRequiredUserDataAfterNewLogin(uid) : null,
	])
}
