import type { uuid } from '@/types/main'
import type { FriendRequestResponseType, FriendSummaryType } from './schemas'

/**
 * The relationship between the signed-in user and one other person. The rules
 * here mirror `validate_friend_request_action` in the database, which stays the
 * authority: the client uses them to offer only the actions the server accepts.
 * A change to one needs the same change to the other, and `friendship.test.ts`
 * lists every case. `docs/specs/friendship.tla` models both, with two clients
 * whose local copies lag behind the server.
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

export function allowedActions(
	state: FriendState
): Array<FriendRequestResponseType> {
	switch (state.status) {
		case 'unknown':
			return []
		case 'unconnected':
			return ['invite']
		case 'friends':
			return ['remove']
		case 'pending':
			return state.invitedBy === 'them' ? ['accept', 'decline'] : ['cancel']
	}
}

/**
 * The action the database stores for `action` in `state`, or why it refuses.
 * An invite to someone who already invited you is stored as an accept.
 */
export function storedAction(
	state: FriendState,
	action: FriendRequestResponseType
):
	| { ok: true; action: FriendRequestResponseType }
	| { ok: false; reason: string } {
	if (state.status === 'unknown') return { ok: false, reason: STILL_LOADING }
	if (
		action === 'invite' &&
		state.status === 'pending' &&
		state.invitedBy === 'them'
	)
		return { ok: true, action: 'accept' }
	if (allowedActions(state).includes(action)) return { ok: true, action }
	return { ok: false, reason: REFUSALS[action](state) }
}

const STILL_LOADING = 'Still loading this friendship. Try again in a moment.'

const REFUSALS: Record<
	FriendRequestResponseType,
	(state: FriendState) => string
> = {
	invite: (state) =>
		state.status === 'friends'
			? 'Already friends'
			: 'Friend request already sent',
	accept: (state) =>
		state.status === 'pending'
			? 'Cannot accept your own friend request'
			: 'Cannot accept: no pending friend request',
	decline: (state) =>
		state.status === 'pending'
			? 'Cannot decline your own friend request (use cancel instead)'
			: 'Cannot decline: no pending friend request',
	cancel: (state) =>
		state.status === 'pending'
			? 'Cannot cancel a request you did not send (use decline instead)'
			: 'Cannot cancel: no pending friend request',
	remove: () => 'Cannot remove: not currently friends',
}
