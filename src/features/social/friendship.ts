import type { uuid } from '@/types/main'
import type { FriendRequestResponseType, FriendSummaryType } from './schemas'

/**
 * The relationship between the signed-in user and one other person. The rules
 * here mirror `validate_friend_request_action` in the database, which stays the
 * authority: the client uses them to offer only the actions the server accepts.
 * A change to `FRIENDSHIP_RULES` needs the same change to the trigger and to
 * `docs/specs/friendship.tla`, which models both, with two clients whose local
 * copies lag behind the server.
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

type FriendRule = { store: FriendRequestResponseType } | { refuse: string }

const STILL_LOADING = 'Still loading this friendship. Try again in a moment.'
const NO_PENDING = (verb: string) => `Cannot ${verb}: no pending friend request`
const NOT_FRIENDS = 'Cannot remove: not currently friends'

/**
 * Every state × action: the action the database stores, or the message it
 * refuses with. `validate_friend_request_action` holds the same rules and
 * raises the same messages. `friendship.test.ts` checks this table against
 * the rule table TLC prints from the spec.
 */
export const FRIENDSHIP_RULES = {
	unknown: {
		invite: { refuse: STILL_LOADING },
		accept: { refuse: STILL_LOADING },
		decline: { refuse: STILL_LOADING },
		cancel: { refuse: STILL_LOADING },
		remove: { refuse: STILL_LOADING },
	},
	unconnected: {
		invite: { store: 'invite' },
		accept: { refuse: NO_PENDING('accept') },
		decline: { refuse: NO_PENDING('decline') },
		cancel: { refuse: NO_PENDING('cancel') },
		remove: { refuse: NOT_FRIENDS },
	},
	pendingByMe: {
		invite: { refuse: 'Friend request already sent' },
		accept: { refuse: 'Cannot accept your own friend request' },
		decline: {
			refuse: 'Cannot decline your own friend request (use cancel instead)',
		},
		cancel: { store: 'cancel' },
		remove: { refuse: NOT_FRIENDS },
	},
	pendingByThem: {
		invite: { store: 'accept' },
		accept: { store: 'accept' },
		decline: { store: 'decline' },
		cancel: {
			refuse: 'Cannot cancel a request you did not send (use decline instead)',
		},
		remove: { refuse: NOT_FRIENDS },
	},
	friends: {
		invite: { refuse: 'Already friends' },
		accept: { refuse: NO_PENDING('accept') },
		decline: { refuse: NO_PENDING('decline') },
		cancel: { refuse: NO_PENDING('cancel') },
		remove: { store: 'remove' },
	},
} as const satisfies Record<
	FriendStateKey,
	Record<FriendRequestResponseType, FriendRule>
>

/**
 * The buttons a state offers: the actions the database stores as they are.
 * An invite to someone who already invited you is accepted, but stored as an
 * accept, so it is not offered as an invite.
 */
export function allowedActions(
	state: FriendState
): Array<FriendRequestResponseType> {
	const rules: Record<FriendRequestResponseType, FriendRule> =
		FRIENDSHIP_RULES[friendStateKey(state)]
	return (Object.keys(rules) as Array<FriendRequestResponseType>).filter(
		(action) => {
			const rule = rules[action]
			return 'store' in rule && rule.store === action
		}
	)
}

/** The action the database stores for `action` in `state`, or why it refuses. */
export function storedAction(
	state: FriendState,
	action: FriendRequestResponseType
):
	| { ok: true; action: FriendRequestResponseType }
	| { ok: false; reason: string } {
	const rule: FriendRule = FRIENDSHIP_RULES[friendStateKey(state)][action]
	return 'store' in rule
		? { ok: true, action: rule.store }
		: { ok: false, reason: rule.refuse }
}
