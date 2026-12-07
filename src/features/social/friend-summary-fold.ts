import {
	and,
	BTreeIndex,
	caseWhen,
	concat,
	createLiveQueryCollection,
	eq,
	inArray,
	max,
} from '@tanstack/db'
import type { FriendSummaryType } from './schemas'
import { ANSWER_OF } from './friendship'
import type { friendRequestActionsCollection } from './collections'
import type { myProfileCollection } from '@/features/profile/collections'

/** The key a pair is stored under, matching the old `friend_summary` fetch. */
const friendPairKey = (pair: { uid_less: string; uid_more: string }): string =>
	`${pair.uid_less}--${pair.uid_more}`

// A column reference as the query builder hands it over, not its value.
type ColumnRef = Parameters<typeof concat>[0]

/**
 * A sortable key for one action, so `max()` can pick the newest of a pair, and
 * the join below can find the action that key came from.
 *
 * `created_at` is fixed-width ISO from PostgREST, so it sorts lexically the way
 * it sorts chronologically. `id` breaks a tie between two actions stamped in
 * the same microsecond, which keeps the pick single-valued — two winners would
 * be two rows under one key — and makes the key unique, so the join matches
 * exactly one action.
 */
const actionSortKey = (action: { created_at: ColumnRef; id: ColumnRef }) =>
	concat(action.created_at, '|', action.id)

const actionsAnswering = (answer: 'yes' | 'no') =>
	(Object.keys(ANSWER_OF) as Array<keyof typeof ANSWER_OF>).filter(
		(action) => ANSWER_OF[action] === answer
	)
const YES = actionsAnswering('yes')
const NO = actionsAnswering('no')

/**
 * Fold the friend-request action log into one summary row per pair — the same
 * shape the `friend_summary` view returns, computed locally.
 *
 * Each action is its writer's answer about the pair, and a "yes" counts while
 * it is newer than every "no" in the pair. So
 * the fold needs, per pair, the newest action, the newest "no", and each
 * person's newest "yes". An aggregate over an empty `caseWhen` reads `''`,
 * which sorts before every key.
 *
 * - The newest action is a "no": no "yes" is newer, so the pair is unconnected.
 * - The newest action is a "yes": its writer is asking. The pair is friends if
 *   the other person's newest "yes" is newer than the newest "no", and pending
 *   otherwise. So in a pending pair the newest action is always the asker's,
 *   and `most_recent_uid_by` names who is asking.
 *
 * Two steps, because the query compiler aggregates values rather than picking a
 * row: group the log by pair to find each pair's keys, then join the newest
 * key back to the action carrying it.
 *
 * `uid` is the other party, relative to the reader, which the view computes
 * from `auth.uid()`. Here the reader's own uid comes from a join to their
 * profile row — the one row `myProfileCollection` holds. A pair whose profile
 * row has not loaded yet folds to nothing rather than to a guess, and fills in
 * on its own when the profile arrives.
 *
 * Takes its sources as arguments so the fold can be exercised over plain local
 * collections — see ./friend-summary-fold.test.ts.
 */
export const createFriendSummaries = (
	actions: typeof friendRequestActionsCollection,
	me: typeof myProfileCollection
) => {
	const latestPerPair = createLiveQueryCollection({
		id: 'friend_pairs',
		autoIndex: 'eager',
		defaultIndexType: BTreeIndex,
		gcTime: 20 * 60 * 1000,
		query: (q) =>
			q
				.from({ action: actions })
				.groupBy(({ action }) => [action.uid_less, action.uid_more])
				.select(({ action }) => ({
					uid_less: action.uid_less,
					uid_more: action.uid_more,
					newest_action_key: max(actionSortKey(action)),
					newest_no_key: max(
						caseWhen(inArray(action.action_type, NO), actionSortKey(action), '')
					),
					less_yes_key: max(
						caseWhen(
							and(
								inArray(action.action_type, YES),
								eq(action.uid_by, action.uid_less)
							),
							actionSortKey(action),
							''
						)
					),
					more_yes_key: max(
						caseWhen(
							and(
								inArray(action.action_type, YES),
								eq(action.uid_by, action.uid_more)
							),
							actionSortKey(action),
							''
						)
					),
				})),
		getKey: friendPairKey,
	})

	return createLiveQueryCollection({
		id: 'friend_summaries',
		autoIndex: 'eager',
		defaultIndexType: BTreeIndex,
		query: (q) =>
			q
				.from({ latest: latestPerPair })
				.join(
					{ action: actions },
					({ latest, action }) =>
						eq(actionSortKey(action), latest.newest_action_key),
					'inner'
				)
				.join({ meLess: me }, ({ latest, meLess }) =>
					eq(latest.uid_less, meLess.uid)
				)
				.join({ meMore: me }, ({ latest, meMore }) =>
					eq(latest.uid_more, meMore.uid)
				)
				.fn.where(({ meLess, meMore }) => !!meLess || !!meMore)
				.fn.select(({ latest, action, meLess }): FriendSummaryType => {
					const otherYesKey =
						action.uid_by === action.uid_less
							? latest.more_yes_key
							: latest.less_yes_key
					return {
						uid_less: action.uid_less,
						uid_more: action.uid_more,
						uid: meLess ? action.uid_more : action.uid_less,
						status:
							ANSWER_OF[action.action_type] === 'no'
								? 'unconnected'
								: otherYesKey > latest.newest_no_key
									? 'friends'
									: 'pending',
						most_recent_created_at: action.created_at,
						most_recent_uid_by: action.uid_by,
						most_recent_uid_for: action.uid_for,
						most_recent_action_type: action.action_type,
					}
				}),
		getKey: friendPairKey,
		// These are module-scope singletons, so they should outlive a navigation
		// that unmounts every subscriber. The 5s default would tear down all
		// three pipelines and re-fold the whole log on the way back.
		gcTime: 20 * 60 * 1000,
	})
}
