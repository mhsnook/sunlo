import type { uuid } from '@/types/main'
import type { FriendRequestResponseType, FriendSummaryType } from './schemas'

/**
 * The relationship between the signed-in user and one other person, as the
 * client folds it from the action log (./friend-summary-fold.ts).
 *
 * `unknown` is the client's own state, with no server equivalent: the local
 * copy has not loaded, so the client cannot tell "no history" from "not here
 * yet". It offers no actions.
 */
export type FriendState =
	| { status: 'unknown' }
	| { status: 'unconnected' }
	| { status: 'pending'; invitedBy: 'me' | 'them' }
	| { status: 'friends' }

export type FriendSummaryView = {
	isReady: boolean
	summary:
		| Pick<FriendSummaryType, 'status' | 'most_recent_uid_by'>
		| null
		| undefined
}

export function friendState(
	{ isReady, summary }: FriendSummaryView,
	otherUid: uuid
): FriendState {
	if (!isReady) return { status: 'unknown' }
	if (!summary || summary.status === 'unconnected')
		return { status: 'unconnected' }
	if (summary.status === 'friends') return { status: 'friends' }
	return {
		status: 'pending',
		invitedBy: summary.most_recent_uid_by === otherUid ? 'them' : 'me',
	}
}

/** The spec's name for each state, as in `docs/specs/friendship.tla`. */
export type FriendStateKey =
	| 'unknown'
	| 'unconnected'
	| 'pendingByMe'
	| 'pendingByThem'
	| 'friends'

export function friendStateKey(state: FriendState): FriendStateKey {
	if (state.status !== 'pending') return state.status
	return state.invitedBy === 'me' ? 'pendingByMe' : 'pendingByThem'
}

/**
 * Each action is one person's answer about the pair. A "yes" counts while it
 * is newer than every "no" in the pair, and two people are friends when both
 * have a "yes" that counts.
 */
export const ANSWER_OF = {
	invite: 'yes',
	accept: 'yes',
	decline: 'no',
	cancel: 'no',
	remove: 'no',
} as const satisfies Record<FriendRequestResponseType, 'yes' | 'no'>

/**
 * The buttons each state shows. The server stores any action, so this table
 * is the only thing that decides which ones a person can take.
 * `friendship.test.ts` checks it against the table TLC prints from
 * `docs/specs/friendship.tla`.
 */
export const FRIENDSHIP_OFFERS = {
	unknown: [],
	unconnected: ['invite'],
	pendingByMe: ['cancel'],
	pendingByThem: ['accept', 'decline'],
	friends: ['remove'],
} as const satisfies Record<
	FriendStateKey,
	ReadonlyArray<FriendRequestResponseType>
>

export function offeredActions(
	state: FriendState
): ReadonlyArray<FriendRequestResponseType> {
	return FRIENDSHIP_OFFERS[friendStateKey(state)]
}
