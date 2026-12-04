import type { Adapter } from 'state-atlas'
import current from '../requests/adapter.ts'

// The same database and the same statements as the current design. Restoring a
// comment is an action here, so it moves out of the list of things that should do nothing.
const { RestoreCommentB, ...offSpec } = current.offSpec

export default {
	...current,
	actions: { ...current.actions, RestoreCommentB },
	offSpec,
} satisfies Adapter
