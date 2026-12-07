import { createPacedMutations, debounceStrategy } from '@tanstack/db'
import type { uuid } from '@/types/main'
import {
	persistUpvoteInserts,
	persistUpvoteUpdates,
	phrasePlaylistUpvotesCollection,
} from './collections'
import type { PhrasePlaylistUpvoteType } from './schemas'

// Toggles are debounced, not sent straight through collection.insert/update:
// a second click that lands while the first click's upsert is in flight would
// otherwise send its UPDATE before the row exists, and match nothing. Clicks
// inside the wait merge into one transaction, and the strategy holds a later
// transaction until the one before it has persisted.
export const togglePlaylistUpvote = createPacedMutations<
	uuid,
	PhrasePlaylistUpvoteType
>({
	onMutate: (playlistId) => {
		if (phrasePlaylistUpvotesCollection.has(playlistId))
			phrasePlaylistUpvotesCollection.update(playlistId, (draft) => {
				draft.deleted = !draft.deleted
			})
		else
			phrasePlaylistUpvotesCollection.insert({
				playlist_id: playlistId,
				deleted: false,
			})
	},
	mutationFn: async ({ transaction }) => {
		// An even number of clicks merges into a mutation that changes nothing:
		// an insert that is already un-upvoted, or an update back to the original.
		const inserts = transaction.mutations.filter(
			(m) => m.type === 'insert' && !m.modified.deleted
		)
		const updates = transaction.mutations.filter(
			(m) =>
				m.type === 'update' &&
				'deleted' in m.original &&
				m.modified.deleted !== m.original.deleted
		)
		if (inserts.length) await persistUpvoteInserts(inserts)
		if (updates.length) await persistUpvoteUpdates(updates)
	},
	strategy: debounceStrategy({ wait: 300 }),
})
