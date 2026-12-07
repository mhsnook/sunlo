import * as z from 'zod'
import { LangSchema } from '@/features/languages/schemas'
import {
	LearningGoalEnumSchema,
	ReviewAnswerModeSchema,
} from '@/features/profile/schemas'

export const CardStatusEnumSchema = z.enum(['active', 'learned', 'skipped'])

export const CardDirectionSchema = z.enum(['forward', 'reverse'])
export type CardDirectionType = z.infer<typeof CardDirectionSchema>

// A `user_deck` row, nothing else. The language name is a lookup on `lang`
// (`languages[deck.lang]` from `@/lib/languages`), not a column we carry.
export const DeckSchema = z.object({
	uid: z.string(),
	lang: LangSchema,
	created_at: z.string(),
	archived: z.boolean(),
	daily_review_goal: z.number(),
	learning_goal: LearningGoalEnumSchema,
	preferred_translation_lang: LangSchema.nullable().default(null),
	review_answer_mode: ReviewAnswerModeSchema.nullable().default(null),
	intention: z.string().nullable().default(null),
	updated_at: z.string().optional(),
})

export type DeckType = z.infer<typeof DeckSchema>

// A `user_card` row, nothing else. Scheduler state (last review, difficulty,
// stability) is derived from the card's reviews — see `card-scheduling.ts`.
export const CardSchema = z.object({
	id: z.string().uuid(),
	created_at: z.string(),
	phrase_id: z.string().uuid(),
	uid: z.string().uuid(),
	lang: LangSchema,
	status: CardStatusEnumSchema,
	direction: CardDirectionSchema.default('forward'),
	updated_at: z.string(),
})

export type CardType = z.infer<typeof CardSchema>
