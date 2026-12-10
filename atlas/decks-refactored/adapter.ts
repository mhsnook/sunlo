import type { Actor, Adapter, AdminDb, Probe, State, Step } from 'state-atlas'
import current from '../decks/adapter.ts'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const LANG = 'kok'
const NEW_PHRASE = 'a71a5000-0000-4000-8000-000000000504'
const ADDED = [
	'a71a5000-0000-4000-8000-000000000502',
	'a71a5000-0000-4000-8000-000000000503',
]
const MOVED = 'a71a5000-0000-4000-8000-000000000506'
const memberA: Actor = { name: 'A', sub: A }

const at = (over: State = {}): State => ({
	deck: 'active',
	card: 'none',
	counted: 'yes',
	...over,
})

const SET_ARCHIVED = `update user_deck set archived = $3 where uid = $1 and lang = $2`
const ADD_PHRASE = `insert into phrase (id, lang, text, only_reverse, draft, added_by) values ($1, $2, $3, false, false, $4)`
const ADD_CARDS = `insert into user_card (id, uid, phrase_id, lang, status, direction)
	values ($1, $3, $4, $5, 'active', 'forward'), ($2, $3, $4, $5, 'active', 'reverse')`

const deckOf = async (db: AdminDb) =>
	(
		await db.query(
			`select id, lang, created_at, created_at <= now() as not_later from user_deck where uid = $1`,
			[A]
		)
	).rows as Array<{
		id: string
		lang: string
		created_at: Date
		not_later: boolean
	}>

const rules: Array<Probe> = [
	{
		name: 'Change the id and the created_at of a deck',
		intent: 'No update changes id or created_at.',
		from: at(),
		consequence: "A's deck has a new id or a new created_at.",
		async run(step: Step, db: AdminDb) {
			const [before] = await deckOf(db)
			await step(
				memberA,
				'sets the deck created_at to 2000-01-01',
				`update user_deck set created_at = '2000-01-01' where uid = $1 and lang = $2`,
				[A, LANG]
			)
			await step(
				memberA,
				'gives the deck a new id',
				`update user_deck set id = $3 where uid = $1 and lang = $2`,
				[A, LANG, MOVED]
			)
			const [after] = await deckOf(db)
			return (
				after.id === before.id &&
				after.created_at.getTime() === before.created_at.getTime()
			)
		},
	},
	{
		name: 'Start a deck dated in the future',
		intent: 'created_at is never later than server time.',
		from: at({ deck: 'none', counted: 'no' }),
		consequence: "A's new deck has a created_at later than the server's time.",
		async run(step: Step, db: AdminDb) {
			const out = await step(
				memberA,
				'starts a deck with created_at in 2126',
				`insert into user_deck (lang, created_at) values ($1, '2126-01-01')`,
				[LANG]
			)
			if (!out.ok) return true
			return (await deckOf(db))[0].not_later
		},
	},
	{
		name: 'Move a deck to another language',
		intent: "A deck's language does not change.",
		from: at(),
		consequence: 'The deck now belongs to another language.',
		async run(step: Step, db: AdminDb) {
			await step(
				memberA,
				'changes the deck to Hindi',
				`update user_deck set lang = 'hin' where uid = $1 and lang = $2`,
				[A, LANG]
			)
			return (await deckOf(db)).every((d) => d.lang === LANG)
		},
	},
]

const [decks] = current.tables!

// Deleting cards with no reviews is the app's un-heart (cards-refactored).
const { EraseCardsA, ...offSpec } = current.offSpec!
void EraseCardsA

// Kept from the current adapter: nobody but the triggers writes or recounts a
// language's counts.
const counts = current.probes!.filter(
	(p) => p.name.includes('learner count') || p.name.includes('recount')
)

export default {
	...current,
	actions: {
		...current.actions,
		// ensureDeck creates or restores the deck, then the phrase and its cards.
		AddPhraseInlineA: {
			as: () => memberA,
			async run(db, st) {
				if (st.deck === 'none')
					await db(`insert into user_deck (lang) values ($1)`, [LANG])
				else if (st.deck === 'archived')
					await db(SET_ARCHIVED, [A, LANG, false])
				await db(ADD_PHRASE, [NEW_PHRASE, LANG, 'State atlas phrase by A', A])
				return db(ADD_CARDS, [...ADDED, A, NEW_PHRASE, LANG])
			},
		},
		AddPhraseInlineHelpingA: {
			as: () => memberA,
			run: (db) =>
				db(ADD_PHRASE, [NEW_PHRASE, LANG, 'State atlas phrase by A', A]),
		},
	},
	offSpec,
	tables: [
		{
			...decks,
			// An insert may create a deck that is already archived: that harms nobody.
			insert: {
				...decks.insert!,
				row: { ...decks.insert!.row, archived: false },
			},
		},
	],
	probes: [...rules, ...counts],
} satisfies Adapter
