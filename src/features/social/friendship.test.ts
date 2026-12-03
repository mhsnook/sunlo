import { describe, expect, it } from 'vitest'
import type { FriendRequestResponseType } from './schemas'
import {
	allowedActions,
	friendState,
	storedAction,
	type FriendState,
} from './friendship'

const THEM = '22222222-2222-4222-8222-222222222222'
const ME = '11111111-1111-4111-8111-111111111111'

const unconnected: FriendState = { status: 'unconnected' }
const sentByMe: FriendState = { status: 'pending', invitedBy: 'me' }
const sentByThem: FriendState = { status: 'pending', invitedBy: 'them' }
const friends: FriendState = { status: 'friends' }

describe('friendState', () => {
	it('is unconnected with no history', () => {
		expect(friendState(undefined, THEM)).toEqual(unconnected)
	})

	it('reads the direction of a pending request', () => {
		expect(
			friendState({ status: 'pending', most_recent_uid_by: THEM }, THEM)
		).toEqual(sentByThem)
		expect(
			friendState({ status: 'pending', most_recent_uid_by: ME }, THEM)
		).toEqual(sentByMe)
	})
})

describe('allowedActions', () => {
	it('offers exactly the actions the database accepts', () => {
		expect(allowedActions(unconnected)).toEqual(['invite'])
		expect(allowedActions(sentByMe)).toEqual(['cancel'])
		expect(allowedActions(sentByThem)).toEqual(['accept', 'decline'])
		expect(allowedActions(friends)).toEqual(['remove'])
	})
})

// Every state × action, with what `validate_friend_request_action` does.
const TABLE: Array<[FriendState, FriendRequestResponseType, string]> = [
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
