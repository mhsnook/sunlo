import type { Adapter, Actor, RaceResult, State } from 'state-atlas'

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
	dirty: 'no',
	...over,
})

// The client sends only lang; uid comes from the column default.
const CREATE = `insert into user_deck (lang) values ($1)`
const SET_ARCHIVED = `update user_deck set archived = $3 where uid = $1 and lang = $2`
// Both directions of a phrase, as the card dropdown and addPhrasesToDeck send them.
const ADD_CARDS = `insert into user_card (id, uid, phrase_id, lang, status, direction)
	values ($1, $3, $4, $5, 'active', 'forward'), ($2, $3, $4, $5, 'active', 'reverse')`
// The pg_cron job's command. Only the database owner may run it.
const REFRESH = `select refresh_meta_language()`
// Staging sets the view directly, so it does not touch meta_language_change.
const REBUILD = `refresh materialized view meta_language`
const ADD_PHRASE = `insert into phrase (id, lang, text, only_reverse, draft, added_by) values ($1, $2, $3, false, false, $4)`

// Start a statement, and report whether it was still waiting after 300 ms.
const start = async <T>(p: Promise<T>) => {
	let settled = false
	const pending = p.finally(() => (settled = true))
	await new Promise((r) => setTimeout(r, 300))
	return { pending, waited: !settled }
}

export default {
	database: DATABASE,
	describe:
		"Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt; no pg_cron, so the timer's function is run on the owner's connection",

	async stage(db, st) {
		await db.withoutTriggers(async () => {
			const insertDeck = (archived: boolean) =>
				db.query(
					`insert into user_deck (uid, lang, archived) values ($1, $2, $3)`,
					[A, LANG, archived]
				)
			// meta_language holds whatever its last rebuild saw, so A is counted
			// when A had an active deck at that rebuild.
			if (st.counted === 'yes') {
				await insertDeck(false)
				await db.query(REBUILD)
				if (st.deck === 'none')
					await db.query(`delete from user_deck where uid = $1 and lang = $2`, [
						A,
						LANG,
					])
				else if (st.deck === 'archived')
					await db.query(SET_ARCHIVED, [A, LANG, true])
			} else if (st.deck !== 'none') await insertDeck(st.deck === 'archived')
			if (st.dirty === 'yes')
				await db.query(`insert into meta_language_change default values`)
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
		const { learners, others, dirty } = (
			await db.query(
				`select coalesce((select learners from meta_language where lang = $2), 0)::int as learners,
					(select count(distinct uid) from user_deck where lang = $2 and uid <> $1 and not archived)::int as others,
					exists (select 1 from meta_language_change) as dirty`,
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
			dirty: dirty ? 'yes' : 'no',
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
		OtherChangeB: {
			as: asB,
			run: (db) =>
				db(ADD_PHRASE, [B_PHRASE, 'hin', 'State atlas phrase by B', B]),
		},
	},

	offSpec: {
		RefreshAsGuestB: {
			intent:
				'A guest cannot rebuild meta_language; only the pg_cron job does (the owner decided to revoke it).',
			as: () => ({ name: 'B', sub: B, anonymous: true }),
			run: (db) => db(REFRESH),
		},
		RefreshAsMemberB: {
			intent:
				'A signed-in person cannot rebuild meta_language; only the pg_cron job does (the owner decided to revoke it).',
			as: asB,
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
			name: 'The timer counts a new deck, drops it when archived, and counts it again when restored',
			intent:
				'meta_language.learners counts only active decks, at the latest by the next run of the pg_cron job (docs/state-machines.md, section 5).',
			from: at({ deck: 'none', counted: 'no', dirty: 'no' }),
			consequence:
				'After one of the steps, the job left the view out of step with the deck, or the step did not mark the view dirty.',
			async run(step, db) {
				// The pg_cron job, run on the owner's connection as pg_cron would.
				const timer = () => db.query(REFRESH)
				const look = async () =>
					(
						await db.query(
							`select coalesce((select learners from meta_language where lang = $2), 0)::int
								- (select count(distinct uid) from user_deck where lang = $2 and uid <> $1 and not archived)::int as mine,
								exists (select 1 from meta_language_change) as dirty`,
							[A, LANG]
						)
					).rows[0] as { mine: number; dirty: boolean }
				const turn = async (
					what: string,
					sql: string,
					args: unknown[],
					mine: number
				) => {
					const out = await step(memberA, what, sql, args)
					const marked = (await look()).dirty
					await timer()
					const after = await look()
					return out.ok && marked && !after.dirty && after.mine === mine
				}
				return (
					(await turn('starts a deck', CREATE, [LANG], 1)) &&
					(await turn('archives it', SET_ARCHIVED, [A, LANG, true], 0)) &&
					(await turn('restores it', SET_ARCHIVED, [A, LANG, false], 1))
				)
			},
		},
		{
			name: 'Move a deck with review sessions to another language',
			intent:
				"Open question: whether a deck's language can change. Nothing in the app changes it.",
			from: at(),
			consequence:
				"The deck now belongs to another language, and user_review_session_lang_uid_fkey (on update cascade) moved A's review session with it. A deck with cards cannot move: user_card_lang_uid_fkey has no cascade. The change does not mark meta_language dirty, so it keeps counting A in the old language until some other change does.",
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
		const look = async () =>
			(
				await admin.query(
					`select (select learners from meta_language where lang = $1)::int as learners,
						(select count(distinct uid) from user_deck where lang = $1 and not archived)::int as decks,
						(select learners from meta_language where lang = $1)::int
							- (select count(distinct uid) from user_deck where lang = $1 and uid <> $2 and not archived)::int as mine,
						exists (select 1 from meta_language_change) as dirty`,
					[LANG, A]
				)
			).rows[0] as {
				learners: number
				decks: number
				mine: number
				dirty: boolean
			}
		const results: Array<RaceResult> = []
		try {
			await clean()
			// Two deck inserts in one language: each only adds a row to
			// meta_language_change, so neither waits for the other.
			await early.query('begin')
			await become(early, memberA)
			const o1 = await attempt(early, CREATE, [LANG])
			await late.query('begin')
			await become(late, memberB)
			const b = await start(attempt(late, CREATE, [LANG]))
			if (b.waited) await early.query('commit')
			const o2 = await b.pending
			await late.query('commit')
			if (!b.waited) await early.query('commit')
			const marked = await look()
			await admin.query(REFRESH)
			const rebuilt = await look()
			results.push({
				title: 'A and B start a deck in the same language at once',
				order: b.waited
					? "A's insert runs; B's waits; A commits; B commits; the timer runs"
					: "A's insert runs; B's insert runs without waiting; B commits; A commits; the timer runs",
				outcomes: { A: say(o1), B: say(o2) },
				after: at({
					counted: rebuilt.mine === 1 ? 'yes' : 'no',
					dirty: rebuilt.dirty ? 'yes' : 'no',
				}),
				held:
					o1.ok &&
					o2.ok &&
					!b.waited &&
					marked.dirty &&
					!rebuilt.dirty &&
					rebuilt.learners === rebuilt.decks,
				consequence: `Before the timer ran, meta_language_change ${marked.dirty ? 'held' : 'did not hold'} a row; after it, meta_language.learners is ${rebuilt.learners} and ${rebuilt.decks} people have an active deck in the language.`,
			})

			await clean()
			// A's deck insert is open while the timer rebuilds the view, and
			// commits before the timer does. The rebuild cannot see A's deck, so
			// A's row in meta_language_change must survive it.
			await admin.query(`insert into meta_language_change default values`)
			await early.query('begin')
			await become(early, memberA)
			const o3 = await attempt(early, CREATE, [LANG])
			await late.query('begin')
			const job = await start(late.query(REFRESH))
			const commitA = await start(early.query('commit'))
			await job.pending
			await commitA.pending
			await late.query('commit')
			const missed = await look()
			await admin.query(REFRESH)
			const next = await look()
			results.push({
				title: 'A starts a deck while the timer rebuilds the view',
				order:
					"A's insert runs; the timer deletes the marks and rebuilds without A's deck; A commits; the timer commits; the timer runs again",
				outcomes: { A: say(o3) },
				after: at({
					counted: next.mine === 1 ? 'yes' : 'no',
					dirty: next.dirty ? 'yes' : 'no',
				}),
				held:
					o3.ok &&
					!job.waited &&
					!commitA.waited &&
					missed.dirty &&
					!next.dirty &&
					next.mine === 1,
				consequence: `The timer ${job.waited ? 'waited for' : 'did not wait for'} A's open insert, and A's commit ${commitA.waited ? 'waited for' : 'did not wait for'} the timer. After the first run A's mark ${missed.dirty ? 'was still there' : 'was gone'} and A was ${missed.mine === 1 ? '' : 'not '}counted; after the next run A was ${next.mine === 1 ? '' : 'not '}counted.`,
			})
			return results
		} finally {
			await clean()
		}
	},
} satisfies Adapter
