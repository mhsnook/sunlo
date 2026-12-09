import type { Adapter, Actor, State, Step } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const LANG = 'kok'
// Two seeded kok phrases: one for the staged card, one for the card an action adds.
const STAGED_PHRASE = 'a417afc8-6c80-4589-a314-55ac756b28f1'
const ADDED_PHRASE = 'd9da12a0-18f3-4836-af4b-8ea9423848ca'
const CARD = 'a71a5000-0000-4000-8000-000000000501'
// The phrase A adds on the new-phrase page or in the inline creator, and one B adds.
const NEW_PHRASE = 'a71a5000-0000-4000-8000-000000000504'
const B_PHRASE = 'a71a5000-0000-4000-8000-000000000505'
const ADDED = [
	'a71a5000-0000-4000-8000-000000000502',
	'a71a5000-0000-4000-8000-000000000503',
]

const memberA: Actor = { name: 'A', sub: A }
const memberB: Actor = { name: 'B', sub: B }
const asA = () => memberA
const asB = () => memberB

const at = (over: State = {}): State => ({
	deck: 'active',
	card: 'none',
	counted: 'yes',
	...over,
})

// The client sends only lang; uid comes from the column default.
const CREATE = `insert into user_deck (lang) values ($1)`
const SET_ARCHIVED = `update user_deck set archived = $3 where uid = $1 and lang = $2`
// Both directions of a phrase, as the card dropdown and addPhrasesToDeck send them.
const ADD_CARDS = `insert into user_card (id, uid, phrase_id, lang, status, direction)
	values ($1, $3, $4, $5, 'active', 'forward'), ($2, $3, $4, $5, 'active', 'reverse')`
// The function the triggers call. Nobody outside the database may run it.
const RECOUNT = `select recount_language(array['kok']::varchar[])`
// A's share of language.learners: the stored count minus the other people
// with an active deck in the language.
const MINE = `select coalesce((select learners from language where lang = $2), 0)::int
	- (select count(*) from user_deck where lang = $2 and uid <> $1 and not archived)::int as mine`
const ADD_PHRASE = `insert into phrase (id, lang, text, only_reverse, draft, added_by) values ($1, $2, $3, false, false, $4)`

const raceOrder = (waited: boolean) =>
	waited
		? "A's write runs; B's waits for the lock on the language row; A commits; B commits"
		: "A's write runs; B's write runs and commits; A commits"

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	async stage(db, st) {
		await db.withoutTriggers(async () => {
			if (st.deck !== 'none')
				await db.query(
					`insert into user_deck (uid, lang, archived) values ($1, $2, $3)`,
					[A, LANG, st.deck === 'archived']
				)
			// The triggers are off, so set the stored count to say what counted says.
			await db.query(
				`update language set learners = $3 + (select count(*) from user_deck where lang = $2 and uid <> $1 and not archived)
					where lang = $2`,
				[A, LANG, st.counted === 'yes' ? 1 : 0]
			)
			if (st.card === 'some')
				await db.query(
					`insert into user_card (id, uid, phrase_id, lang, status, direction) values ($1, $2, $3, $4, 'active', 'forward')`,
					[CARD, A, STAGED_PHRASE, LANG]
				)
		})
	},

	async read(db, before) {
		const deck = (
			await db.query(
				`select archived from user_deck where uid = $1 and lang = $2`,
				[A, LANG]
			)
		).rows[0]
		const cards = (
			await db.query(
				`select count(*)::int as n from user_card where uid = $1 and lang = $2`,
				[A, LANG]
			)
		).rows[0].n as number
		const mine = (await db.query(MINE, [A, LANG])).rows[0].mine as number
		if (mine !== 0 && mine !== 1)
			throw new Error(`language.learners gives A a share of ${mine}`)
		return {
			...before,
			deck: deck ? (deck.archived ? 'archived' : 'active') : 'none',
			card: cards > 0 ? 'some' : 'none',
			counted: mine === 1 ? 'yes' : 'no',
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		CreateA: { as: asA, run: (db) => db(CREATE, [LANG]) },
		ArchiveA: { as: asA, run: (db) => db(SET_ARCHIVED, [A, LANG, true]) },
		UnarchiveA: { as: asA, run: (db) => db(SET_ARCHIVED, [A, LANG, false]) },
		// ensureDeck decides from the deck the client holds, then the card insert follows.
		AddCardA: {
			as: asA,
			async run(db, st) {
				if (st.deck === 'none') await db(CREATE, [LANG])
				else if (st.deck === 'archived')
					await db(SET_ARCHIVED, [A, LANG, false])
				return db(ADD_CARDS, [...ADDED, A, ADDED_PHRASE, LANG])
			},
		},
		AddPhraseWithCardA: {
			as: asA,
			async run(db, st) {
				if (st.deck === 'none') await db(CREATE, [LANG])
				else if (st.deck === 'archived')
					await db(SET_ARCHIVED, [A, LANG, false])
				await db(ADD_PHRASE, [NEW_PHRASE, LANG, 'State atlas phrase by A', A])
				return db(ADD_CARDS, [...ADDED, A, NEW_PHRASE, LANG])
			},
		},
		AddPhraseInlineA: {
			as: asA,
			async run(db) {
				await db(ADD_PHRASE, [NEW_PHRASE, LANG, 'State atlas phrase by A', A])
				return db(ADD_CARDS, [...ADDED, A, NEW_PHRASE, LANG])
			},
		},
	},

	offSpec: {
		EraseDeckA: {
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md).',
			as: asA,
			run: (db) =>
				db(`delete from user_deck where uid = $1 and lang = $2`, [A, LANG]),
		},
		EraseCardsA: {
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md).',
			as: asA,
			run: (db) =>
				db(`delete from user_card where uid = $1 and lang = $2`, [A, LANG]),
		},
		ArchiveForA: {
			intent: "Nobody archives another person's deck.",
			as: asB,
			run: (db) => db(SET_ARCHIVED, [A, LANG, true]),
		},
		UnarchiveForA: {
			intent: "Nobody restores another person's deck.",
			as: asB,
			run: (db) => db(SET_ARCHIVED, [A, LANG, false]),
		},
		CreateForA: {
			intent: "Nobody creates a deck in another person's name.",
			as: asB,
			scope: (st) => st.deck === 'none',
			run: (db) =>
				db(`insert into user_deck (uid, lang) values ($1, $2)`, [A, LANG]),
		},
		AddCardForA: {
			intent: "Nobody adds a card to another person's deck.",
			as: asB,
			run: (db) => db(ADD_CARDS, [...ADDED, A, ADDED_PHRASE, LANG]),
		},
	},

	tables: [
		{
			table: 'user_deck',
			actor: memberA,
			insert: {
				from: at({ deck: 'none', counted: 'no' }),
				// The app sends only lang. learning_goal is listed at its default
				// because the learner sets it in deck settings straight after, so
				// choosing it on insert gives nothing the update does not.
				row: { lang: LANG, learning_goal: 'moving' },
			},
			update: {
				from: at(),
				where: { uid: A, lang: LANG },
				// Deck settings, the archive button and the coach's saveDeckIntention.
				declared: [
					'archived',
					'learning_goal',
					'daily_review_goal',
					'preferred_translation_lang',
					'review_answer_mode',
					'intention',
				],
			},
		},
	],

	probes: [
		...(
			[
				[memberB, 'A signed-in person'],
				[{ name: 'B', sub: B, anonymous: true }, 'A guest'],
			] as const
		).flatMap(([actor, who]) => [
			{
				name: `${who} writes a language's learner count`,
				intent: "Nobody but the triggers writes a language's counts.",
				from: at(),
				consequence: `${who} changed language.learners directly.`,
				async run(step: Step) {
					const out = await step(
						actor,
						'sets the learner count to 99',
						`update language set learners = 99 where lang = $1`,
						[LANG]
					)
					return !out.ok || out.rows === 0
				},
			},
			{
				name: `${who} runs the recount`,
				intent:
					'Nobody outside the database runs the recount; only the triggers do.',
				from: at(),
				consequence: `${who} ran recount_language().`,
				async run(step: Step) {
					const out = await step(actor, 'runs recount_language()', RECOUNT)
					return !out.ok
				},
			},
		]),
		{
			name: "A adds a phrase, and the language's phrase count follows",
			intent: 'language.phrases_to_learn counts the phrases in the language.',
			from: at(),
			consequence:
				'After the insert, phrases_to_learn differs from the number of phrases in the language.',
			async run(step, db) {
				const out = await step(memberA, 'adds a phrase', ADD_PHRASE, [
					NEW_PHRASE,
					LANG,
					'State atlas phrase by A',
					A,
				])
				const { stored, actual } = (
					await db.query(
						`select (select phrases_to_learn from language where lang = $1)::int as stored,
							(select count(*) from phrase where lang = $1)::int as actual`,
						[LANG]
					)
				).rows[0]
				return out.ok && stored === actual
			},
		},
		{
			name: 'Move a deck with review sessions to another language',
			intent:
				"Open question: whether a deck's language can change. Nothing in the app changes it.",
			from: at(),
			consequence:
				"The deck now belongs to another language, and user_review_session_lang_uid_fkey (on update cascade) moved A's review session with it. A deck with cards cannot move: user_card_lang_uid_fkey has no cascade.",
			async run(step, db) {
				const session = await step(
					memberA,
					'starts a review session in the deck',
					`insert into user_review_session (lang, day_session) values ($1, current_date)`,
					[LANG]
				)
				if (!session.ok) return true
				const moved = await step(
					memberA,
					'changes the deck to Hindi',
					`update user_deck set lang = 'hin' where uid = $1 and lang = $2`,
					[A, LANG]
				)
				const sessions = (
					await db.query(
						`select count(*)::int as n from user_review_session where uid = $1 and lang = 'hin'`,
						[A]
					)
				).rows[0].n as number
				return !(moved.ok && moved.rows > 0 && sessions > 0)
			},
		},
		{
			name: 'Review a card in an archived deck',
			intent:
				'Open question (section 5, "Decide"): whether the database accepts cards, reviews and sessions in an archived deck.',
			from: at({ deck: 'archived', card: 'some' }),
			consequence:
				'A started a review session and recorded a review in a deck that is archived. The review routes under /learn/$lang do not check whether the deck is archived either.',
			async run(step) {
				const session = await step(
					memberA,
					'starts a review session in the archived deck',
					`insert into user_review_session (lang, day_session) values ($1, current_date)`,
					[LANG]
				)
				if (!session.ok) return true
				const review = await step(
					memberA,
					'records a review of a card in it',
					`insert into user_card_review (score, day_session, lang, phrase_id, direction, stage) values (3, current_date, $1, $2, 'forward', 1)`,
					[LANG, STAGED_PHRASE]
				)
				return !review.ok
			},
		},
	],

	async races(connect, { become, attempt, say }) {
		const admin = await connect()
		const early = await connect()
		const late = await connect()
		const clean = async () => {
			await admin.query(
				`delete from user_deck where lang = $1 and uid = any($2::uuid[])`,
				[LANG, [A, B]]
			)
			await admin.query(`delete from phrase where id = any($1::uuid[])`, [
				[NEW_PHRASE, B_PHRASE],
			])
		}
		const look = async () =>
			(
				await admin.query(
					`select l.learners, l.phrases_to_learn,
						(select count(*) from user_deck d where d.lang = l.lang and not d.archived)::int as decks,
						(select count(*) from phrase p where p.lang = l.lang)::int as phrases,
						l.learners - (select count(*) from user_deck d where d.lang = l.lang and d.uid <> $2 and not d.archived)::int as mine
					from language l where l.lang = $1`,
					[LANG, A]
				)
			).rows[0] as {
				learners: number
				phrases_to_learn: number
				decks: number
				phrases: number
				mine: number
			}
		// Two writes in one language at once, A's first. If B's statement is
		// still waiting after 300 ms, commit A so that B can finish.
		const race = async (
			first: [string, Array<unknown>],
			second: [string, Array<unknown>]
		) => {
			await early.query('begin')
			await become(early, memberA)
			const o1 = await attempt(early, ...first)
			await late.query('begin')
			await become(late, memberB)
			let settled = false
			const pending = attempt(late, ...second).finally(() => (settled = true))
			await new Promise((r) => setTimeout(r, 300))
			const waited = !settled
			if (waited) await early.query('commit')
			const o2 = await pending
			await late.query('commit')
			if (!waited) await early.query('commit')
			return { o1, o2, waited, after: await look() }
		}
		try {
			await clean()
			const decks = await race([CREATE, [LANG]], [CREATE, [LANG]])
			await clean()
			const phrases = await race(
				[ADD_PHRASE, [NEW_PHRASE, LANG, 'State atlas phrase by A', A]],
				[ADD_PHRASE, [B_PHRASE, LANG, 'State atlas phrase by B', B]]
			)
			return [
				{
					title: 'A and B start a deck in the same language at once',
					order: raceOrder(decks.waited),
					outcomes: { A: say(decks.o1), B: say(decks.o2) },
					after: at({ counted: decks.after.mine === 1 ? 'yes' : 'no' }),
					held:
						decks.o1.ok &&
						decks.o2.ok &&
						decks.after.learners === decks.after.decks,
					consequence: `language.learners is ${decks.after.learners} and ${decks.after.decks} people have an active deck in the language.`,
				},
				{
					title: 'A and B add a phrase in the same language at once',
					order: raceOrder(phrases.waited),
					outcomes: { A: say(phrases.o1), B: say(phrases.o2) },
					after: at({
						deck: 'none',
						counted: phrases.after.mine === 1 ? 'yes' : 'no',
					}),
					held:
						phrases.o1.ok &&
						phrases.o2.ok &&
						phrases.after.phrases_to_learn === phrases.after.phrases,
					consequence: `language.phrases_to_learn is ${phrases.after.phrases_to_learn} and the language has ${phrases.after.phrases} phrases.`,
				},
			]
		} finally {
			await clean()
		}
	},
} satisfies Adapter
