import { describe, expect, it } from 'vitest'
import {
	cardsRemaining,
	completeScreen,
	currentStage,
	isSessionDone,
	reviewRowStage,
	stageAfter,
} from './stage'

const none = { milestones: [], reviews: [] }

describe('currentStage', () => {
	it('is stage 1 for a session with no evidence', () => {
		expect(currentStage(none)).toBe(1)
	})

	it('takes the highest milestone, whatever order the milestones synced in', () => {
		expect(
			currentStage({
				milestones: [{ stage: 4 }, { stage: 2 }, { stage: null }],
				reviews: [],
			})
		).toBe(4)
	})

	it('reads the go-back pass from a stage-2 review when its milestone is missing', () => {
		expect(currentStage({ milestones: [], reviews: [{ stage: 2 }] })).toBe(2)
	})

	it('reads the again round from a stage-3 review when its milestone is missing', () => {
		expect(
			currentStage({ milestones: [{ stage: 1 }], reviews: [{ stage: 3 }] })
		).toBe(4)
	})

	it('ignores milestone stage 0 from older sessions', () => {
		expect(currentStage({ milestones: [{ stage: 0 }], reviews: [] })).toBe(1)
	})
})

describe('isSessionDone', () => {
	it('is done when every card passed', () => {
		expect(isSessionDone(1, { unreviewed: 0, again: 0 })).toBe(true)
	})

	it('is not done while a card in the first pass is unreviewed', () => {
		expect(isSessionDone(1, { unreviewed: 2, again: 0 })).toBe(false)
	})

	it('is not done at the end of the go-back pass with cards still unreviewed', () => {
		expect(isSessionDone(2, { unreviewed: 1, again: 0 })).toBe(false)
	})

	it('is done when the again round has no cards left, even with skipped cards', () => {
		expect(isSessionDone(4, { unreviewed: 3, again: 0 })).toBe(true)
	})

	it('is done when the learner chose to finish', () => {
		expect(isSessionDone(5, { unreviewed: 3, again: 2 })).toBe(true)
	})
})

describe('completeScreen', () => {
	it('offers the again round after a first pass with every card reviewed', () => {
		expect(completeScreen(1, { unreviewed: 0, again: 2 })).toBe('again')
	})

	it('offers to go back after a first pass with cards skipped', () => {
		expect(completeScreen(1, { unreviewed: 2, again: 1 })).toBe('go-back')
	})

	it('offers to go back again at the end of the go-back pass', () => {
		expect(completeScreen(2, { unreviewed: 1, again: 0 })).toBe('go-back')
	})

	it('re-offers the again round while Again cards remain', () => {
		expect(completeScreen(4, { unreviewed: 0, again: 1 })).toBe('again')
	})

	it('is done when nothing is left', () => {
		expect(completeScreen(4, { unreviewed: 0, again: 0 })).toBe('done')
	})
})

describe('cardsRemaining', () => {
	it('counts the unreviewed cards while the go-back pass is on offer', () => {
		expect(cardsRemaining(1, { unreviewed: 3, again: 2 })).toBe(3)
		expect(cardsRemaining(2, { unreviewed: 1, again: 0 })).toBe(1)
	})

	it('counts the Again cards once every card has been seen', () => {
		expect(cardsRemaining(1, { unreviewed: 0, again: 2 })).toBe(2)
		expect(cardsRemaining(2, { unreviewed: 0, again: 4 })).toBe(4)
	})

	it('counts the Again cards from the again round on', () => {
		expect(cardsRemaining(3, { unreviewed: 5, again: 2 })).toBe(2)
		expect(cardsRemaining(4, { unreviewed: 0, again: 1 })).toBe(1)
	})

	it('is 0 when the session is done', () => {
		expect(cardsRemaining(1, { unreviewed: 0, again: 0 })).toBe(0)
		expect(cardsRemaining(5, { unreviewed: 3, again: 2 })).toBe(0)
	})
})

describe('stageAfter', () => {
	it('starts the go-back pass', () => {
		expect(stageAfter(1, 'go-back', { unreviewed: 2, again: 0 })).toBe(2)
	})

	it('changes nothing when the go-back pass already started', () => {
		expect(stageAfter(2, 'go-back', { unreviewed: 1, again: 0 })).toBe(2)
	})

	it('skips the go-back pass into the again offer when Again cards exist', () => {
		expect(stageAfter(1, 'skip-go-back', { unreviewed: 2, again: 1 })).toBe(3)
	})

	it('finishes when the go-back pass is skipped and no Again cards exist', () => {
		expect(stageAfter(2, 'skip-go-back', { unreviewed: 2, again: 0 })).toBe(5)
	})

	it('starts the again round from any earlier stage', () => {
		expect(stageAfter(1, 'review-again', { unreviewed: 0, again: 2 })).toBe(4)
		expect(stageAfter(3, 'review-again', { unreviewed: 0, again: 2 })).toBe(4)
	})

	it('never moves a stage backwards', () => {
		expect(stageAfter(4, 'go-back', { unreviewed: 1, again: 1 })).toBe(4)
	})

	it('finishes', () => {
		expect(stageAfter(4, 'finish', { unreviewed: 0, again: 1 })).toBe(5)
	})
})

describe('reviewRowStage', () => {
	it('keeps the scoring passes and folds the rest into 3', () => {
		expect([1, 2, 3, 4, 5].map((s) => reviewRowStage(s as 1))).toEqual([
			1, 2, 3, 3, 3,
		])
	})
})
