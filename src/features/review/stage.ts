import type { ReviewStages } from './review-utils'

/**
 * Stages only move forward, so the current stage is the highest stage that any
 * evidence proves, and the order the evidence syncs in does not matter. Do not
 * switch this to "newest milestone wins": a milestone that syncs late from
 * another device would move the stage backwards.
 *
 * A milestone records a decision from the complete screen. A review row records
 * its pass, so it proves a stage even when that stage's milestone is missing.
 */
export type StageEvidence = {
	milestones: Array<{ stage: number | null }>
	reviews: Array<{ stage: number }>
}

export type SessionProgress = {
	unreviewed: number
	again: number
}

const clampStage = (stage: number): ReviewStages =>
	Math.min(5, Math.max(1, Math.trunc(stage))) as ReviewStages

export function currentStage({
	milestones,
	reviews,
}: StageEvidence): ReviewStages {
	let stage = 1
	for (const milestone of milestones)
		if (milestone.stage !== null) stage = Math.max(stage, milestone.stage)
	for (const review of reviews) {
		if (review.stage === 2) stage = Math.max(stage, 2)
		else if (review.stage === 3) stage = Math.max(stage, 4)
	}
	return clampStage(stage)
}

/**
 * Finished when the learner chose to stop (stage 5), when every card has a
 * passing score, or when the scoring passes are over and no card still needs
 * another try.
 */
export function isSessionDone(
	stage: ReviewStages,
	{ unreviewed, again }: SessionProgress
): boolean {
	if (stage === 5) return true
	if (again > 0) return false
	return unreviewed === 0 || stage >= 3
}

export type CompleteScreen = 'go-back' | 'again' | 'done'

/** Which offer the complete screen shows once the cursor reaches the end. */
export function completeScreen(
	stage: ReviewStages,
	progress: SessionProgress
): CompleteScreen {
	if (isSessionDone(stage, progress)) return 'done'
	if (progress.unreviewed > 0 && stage <= 2) return 'go-back'
	return 'again'
}

/** How many cards the learner has left today, in the pass they are on. */
export function cardsRemaining(
	stage: ReviewStages,
	progress: SessionProgress
): number {
	const screen = completeScreen(stage, progress)
	if (screen === 'done') return 0
	return screen === 'go-back' ? progress.unreviewed : progress.again
}

export type StageDecision =
	/** Go back for the cards skipped in the first pass. */
	| 'go-back'
	/** Leave the skipped cards for another day. */
	| 'skip-go-back'
	/** Start (or restart) the round of cards scored Again. */
	| 'review-again'
	/** Stop for today. */
	| 'finish'

/**
 * The stage a decision leads to. A result no higher than `stage` changes
 * nothing, and the caller writes no milestone for it.
 */
export function stageAfter(
	stage: ReviewStages,
	decision: StageDecision,
	{ again }: SessionProgress
): ReviewStages {
	const target: ReviewStages =
		decision === 'go-back'
			? 2
			: decision === 'skip-go-back'
				? again > 0
					? 3
					: 5
				: decision === 'review-again'
					? 4
					: 5
	return target > stage ? target : stage
}

/**
 * The `stage` a review row stores: the scoring passes keep their number, and
 * everything from the again round on is 3. Review rows use a 1–3 scale, while
 * sessions use 1–5.
 */
export function reviewRowStage(stage: ReviewStages): 1 | 2 | 3 {
	return stage === 1 ? 1 : stage === 2 ? 2 : 3
}
