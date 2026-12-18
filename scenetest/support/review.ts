import type { Page } from 'playwright'

/**
 * Reveals the card on screen if it is face down, scores it, and waits for it
 * to leave. Returns false, and scores nothing, when the review-complete
 * screen is up instead of a card.
 */
export async function scoreCurrentCard(page: Page, ratingTestId: string) {
	const complete = page.getByTestId('review-complete-page')
	const reveal = page.getByTestId('reveal-answer-button')
	const rating = page.getByTestId(ratingTestId)
	await complete
		.or(reveal)
		.or(rating)
		.first()
		.waitFor({ state: 'visible', timeout: 5000 })
	if (await complete.isVisible()) return false
	if (await reveal.isVisible()) await reveal.click()
	await rating.click()
	// The next card arrives face down, or the complete screen replaces the card.
	await rating.waitFor({ state: 'hidden', timeout: 5000 })
	return true
}
