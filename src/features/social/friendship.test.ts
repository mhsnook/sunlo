import { describe, expect, it } from 'vitest'
import {
	FRIENDSHIP_RULES,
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

describe('storedAction', () => {
	it('reads what the database stores from FRIENDSHIP_RULES', () => {
		expect(storedAction(sentByThem, 'invite')).toEqual({
			ok: true,
			action: 'accept',
		})
		expect(storedAction(friends, 'invite')).toEqual({
			ok: false,
			reason: 'Already friends',
		})
		expect(storedAction(unknown, 'remove').ok).toBe(false)
	})
})

// The rules TLC prints from docs/specs/friendship.tla. `scripts/check-tla.sh`
// fails when the spec and friendship.table.json differ, so the spec, the JSON
// and FRIENDSHIP_RULES agree.
describe('the TLA+ spec', () => {
	it('covers every cell of FRIENDSHIP_RULES', () => {
		const cells = Object.entries(FRIENDSHIP_RULES).flatMap(([state, row]) =>
			Object.keys(row).map((action) => `${state} ${action}`)
		)
		expect(specTable.map((rule) => `${rule.state} ${rule.action}`)).toEqual(
			cells.toSorted()
		)
	})

	it.each(specTable)('$state + $action → $stored', (rule) => {
		const rules: Record<
			string,
			Record<string, { store?: string; refuse?: string }>
		> = FRIENDSHIP_RULES
		const cell = rules[rule.state][rule.action]
		if (rule.stored === 'refuse') expect(cell.refuse?.trim()).toBeTruthy()
		else expect(cell).toEqual({ store: rule.stored })
	})
})
