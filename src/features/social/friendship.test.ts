import { describe, expect, it } from 'vitest'
import type { FriendRequestResponseType } from './schemas'
import {
	allowedActions,
	friendState,
	storedAction,
	type FriendState,
} from './friendship'
import specTable from '../../../docs/specs/friendship.table.json'

const THEM = '22222222-2222-4222-8222-222222222222'
const ME = '11111111-1111-4111-8111-111111111111'

const unknown: FriendState = { status: 'unknown' }
const unconnected: FriendState = { status: 'unconnected' }
const sentByMe: FriendState = { status: 'pending', invitedBy: 'me' }
const sentByThem: FriendState = { status: 'pending', invitedBy: 'them' }
const friends: FriendState = { status: 'friends' }

describe('friendState', () => {
	it('is unknown until the summaries load, whatever the summary says', () => {
		expect(friendState({ isReady: false, summary: undefined }, THEM)).toEqual(
			unknown
		)
		expect(
			friendState(
				{
					isReady: false,
					summary: { status: 'friends', most_recent_uid_by: THEM },
				},
				THEM
			)
		).toEqual(unknown)
	})

	it('is unconnected with no history', () => {
		expect(friendState({ isReady: true, summary: undefined }, THEM)).toEqual(
			unconnected
		)
	})

	it('reads the direction of a pending request', () => {
		expect(
			friendState(
				{
					isReady: true,
					summary: { status: 'pending', most_recent_uid_by: THEM },
				},
				THEM
			)
		).toEqual(sentByThem)
		expect(
			friendState(
				{
					isReady: true,
					summary: { status: 'pending', most_recent_uid_by: ME },
				},
				THEM
			)
		).toEqual(sentByMe)
	})
})

describe('allowedActions', () => {
	it('offers exactly the actions the database accepts', () => {
		expect(allowedActions(unknown)).toEqual([])
		expect(allowedActions(unconnected)).toEqual(['invite'])
		expect(allowedActions(sentByMe)).toEqual(['cancel'])
		expect(allowedActions(sentByThem)).toEqual(['accept', 'decline'])
		expect(allowedActions(friends)).toEqual(['remove'])
	})
})

// Every state × action, with what `validate_friend_request_action` does.
// `unknown` is client-only: the client refuses before the server sees it.
const STILL_LOADING = 'Still loading this friendship. Try again in a moment.'
const TABLE: Array<[FriendState, FriendRequestResponseType, string]> = [
	[unknown, 'invite', STILL_LOADING],
	[unknown, 'accept', STILL_LOADING],
	[unknown, 'decline', STILL_LOADING],
	[unknown, 'cancel', STILL_LOADING],
	[unknown, 'remove', STILL_LOADING],
	[unconnected, 'invite', 'invite'],
	[unconnected, 'accept', 'Cannot accept: no pending friend request'],
	[unconnected, 'decline', 'Cannot decline: no pending friend request'],
	[unconnected, 'cancel', 'Cannot cancel: no pending friend request'],
	[unconnected, 'remove', 'Cannot remove: not currently friends'],
	[sentByMe, 'invite', 'Friend request already sent'],
	[sentByMe, 'accept', 'Cannot accept your own friend request'],
	[
		sentByMe,
		'decline',
		'Cannot decline your own friend request (use cancel instead)',
	],
	[sentByMe, 'cancel', 'cancel'],
	[sentByMe, 'remove', 'Cannot remove: not currently friends'],
	[sentByThem, 'invite', 'accept'],
	[sentByThem, 'accept', 'accept'],
	[sentByThem, 'decline', 'decline'],
	[
		sentByThem,
		'cancel',
		'Cannot cancel a request you did not send (use decline instead)',
	],
	[sentByThem, 'remove', 'Cannot remove: not currently friends'],
	[friends, 'invite', 'Already friends'],
	[friends, 'accept', 'Cannot accept: no pending friend request'],
	[friends, 'decline', 'Cannot decline: no pending friend request'],
	[friends, 'cancel', 'Cannot cancel: no pending friend request'],
	[friends, 'remove', 'remove'],
]

describe('storedAction', () => {
	it.each(TABLE)('%o + %s → %s', (state, action, expected) => {
		const result = storedAction(state, action)
		expect(result.ok ? result.action : result.reason).toBe(expected)
	})
})

// The rules TLC prints from docs/specs/friendship.tla. `scripts/check-tla.sh`
// fails when the spec and this file differ, so the spec, this file and
// `friendship.ts` agree.
describe('the TLA+ spec', () => {
	const SPEC_STATES: Record<string, FriendState> = {
		unknown,
		unconnected,
		pendingByMe: sentByMe,
		pendingByThem: sentByThem,
		friends,
	}

	it.each(specTable)('$state + $action → $stored', (rule) => {
		const state = SPEC_STATES[rule.state]
		const action = rule.action as FriendRequestResponseType
		const result = storedAction(state, action)
		expect(result.ok).toBe(rule.offered)
		expect(result.ok ? result.action : 'refuse').toBe(rule.stored)
	})
})
