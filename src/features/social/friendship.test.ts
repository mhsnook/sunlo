import { describe, expect, it } from 'vitest'
import {
	ANSWER_OF,
	FRIENDSHIP_OFFERS,
	friendState,
	offeredActions,
} from './friendship'

const THEM = '22222222-2222-4222-8222-222222222222'
const ME = '11111111-1111-4111-8111-111111111111'

describe('friendState', () => {
	it('is unknown until the summaries load, whatever the summary says', () => {
		expect(friendState({ isReady: false, summary: undefined }, THEM)).toEqual({
			status: 'unknown',
		})
		expect(
			friendState(
				{
					isReady: false,
					summary: { status: 'friends', most_recent_uid_by: THEM },
				},
				THEM
			)
		).toEqual({ status: 'unknown' })
	})

	it('is unconnected with no history', () => {
		expect(friendState({ isReady: true, summary: undefined }, THEM)).toEqual({
			status: 'unconnected',
		})
	})

	it('reads the direction of a pending request from who acted last', () => {
		const pendingBy = (uid: string) =>
			friendState(
				{
					isReady: true,
					summary: { status: 'pending', most_recent_uid_by: uid },
				},
				THEM
			)
		expect(pendingBy(THEM)).toEqual({ status: 'pending', invitedBy: 'them' })
		expect(pendingBy(ME)).toEqual({ status: 'pending', invitedBy: 'me' })
	})

	it('offers nothing while it is unknown', () => {
		expect(offeredActions({ status: 'unknown' })).toEqual([])
	})
})

describe('FRIENDSHIP_OFFERS', () => {
	it('gives each loaded state one "no", and a "yes" where I am not asking yet', () => {
		const offered = Object.entries(FRIENDSHIP_OFFERS).map(
			([state, actions]) => ({
				state,
				answers: actions.map((action) => ANSWER_OF[action]),
			})
		)
		expect(offered).toEqual([
			{ state: 'unknown', answers: [] },
			{ state: 'unconnected', answers: ['yes'] },
			{ state: 'pendingByMe', answers: ['no'] },
			{ state: 'pendingByThem', answers: ['yes', 'no'] },
			{ state: 'friends', answers: ['no'] },
		])
	})
})
