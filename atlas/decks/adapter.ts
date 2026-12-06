import type { Adapter, Actor, State } from 'state-atlas'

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
const REFRESH = `select refresh_meta_language()`
const ADD_PHRASE = `insert into phrase (id, lang, text, only_reverse, draft, added_by) values ($1, $2, $3, false, false, $4)`

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	async stage(db, st) {
		await db.withoutTriggers(async () => {
			const insertDeck = () =>
				db.query(
					`insert into user_deck (uid, lang, archived) values ($1, $2, $3)`,
					[A, LANG, st.deck === 'archived']
				)
			// meta_language holds whatever its last refresh saw, so A is counted
			// when A had a deck at that refresh.
			if (st.counted === 'yes') {
				await insertDeck()
				await db.query(REFRESH)
				if (st.deck === 'none')
					await db.query(`delete from user_deck where uid = $1 and lang = $2`, [
						A,
						LANG,
					])
			} else if (st.deck !== 'none') await insertDeck()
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
		const { learners, others } = (
			await db.query(
				`select coalesce((select learners from meta_language where lang = $2), 0)::int as learners,
					(select count(distinct uid) from user_deck where lang = $2 and uid <> $1)::int as others`,
				[A, LANG]
			)
		).rows[0]
		const mine = learners - others
		if (mine !== 0 && mine !== 1)
			throw new Error(
				`meta_language counts ${learners} learners and ${others} other people have a deck, so A's share is ${mine}`
			)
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
		OtherRefreshB: {
			as: asB,
			run: (db) =>
				db(ADD_PHRASE, [B_PHRASE, 'hin', 'State atlas phrase by B', B]),
		},
	},

	offSpec: {
		RefreshAsGuestB: {
			intent:
				'Open question: refresh_meta_language is security definer and granted to anon and authenticated, so any visitor can refresh the view; the app never calls it. docs/database.md asks for an is_anonymous check in a security definer function that writes public content.',
			as: () => ({ name: 'B', sub: B, anonymous: true }),
			run: (db) => db(REFRESH),
		},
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
			await admin.query(REFRESH)
		}
		try {
			await clean()
			// A's insert refreshes meta_language and holds the view's lock until A
			// commits; B's refresh waits for that lock.
			await early.query('begin')
			await become(early, memberA)
			const o1 = await attempt(early, CREATE, [LANG])
			await late.query('begin')
			await become(late, memberB)
			let settled = false
			const pending = attempt(late, CREATE, [LANG]).finally(
				() => (settled = true)
			)
			await new Promise((r) => setTimeout(r, 300))
			const waited = !settled
			if (waited) await early.query('commit')
			const o2 = await pending
			await late.query('commit')
			if (!waited) await early.query('commit')
			const row = (
				await admin.query(
					`select (select learners from meta_language where lang = $1)::int as learners,
						(select count(distinct uid) from user_deck where lang = $1)::int as decks`,
					[LANG]
				)
			).rows[0]
			const counted = (
				await admin.query(
					`select (select learners from meta_language where lang = $1)::int
						- (select count(distinct uid) from user_deck where lang = $1 and uid <> $2)::int as mine`,
					[LANG, A]
				)
			).rows[0].mine as number
			return [
				{
					title: 'A and B start a deck in the same language at once',
					order: waited
						? "A's insert runs; B's waits for the lock on meta_language; A commits; B commits"
						: "A's insert runs; B's insert runs and commits; A commits",
					outcomes: { A: say(o1), B: say(o2) },
					after: at({ counted: counted === 1 ? 'yes' : 'no' }),
					held: row.learners === row.decks,
					consequence: `meta_language.learners is ${row.learners} and ${row.decks} people have a deck in the language.`,
				},
			]
		} finally {
			await clean()
		}
	},
} satisfies Adapter
