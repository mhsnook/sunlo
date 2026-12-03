import { createPacedMutations, queueStrategy } from '@tanstack/db'
import type { uuid } from '@/types/main'
import {
	persistUpvoteInserts,
	persistUpvoteUpdates,
	phrasePlaylistUpvotesCollection,
} from './collections'
import type { PhrasePlaylistUpvoteType } from './schemas'

// Toggles go through a queue, not straight to collection.insert/update: a
// second click that lands while the first click's upsert is in flight would
// otherwise send its UPDATE before the row exists, and match nothing.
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
		const inserts = transaction.mutations.filter((m) => m.type === 'insert')
		const updates = transaction.mutations.filter((m) => m.type === 'update')
		if (inserts.length) await persistUpvoteInserts(inserts)
		if (updates.length) await persistUpvoteUpdates(updates)
	},
	strategy: queueStrategy({ wait: 0 }),
})
