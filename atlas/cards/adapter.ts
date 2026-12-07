import type { Actor, ActorDb, Adapter, State } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const ADMIN = 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0'
const PH = 'a71a5000-0000-4000-8000-000000000601'
const FWD = 'a71a5000-0000-4000-8000-000000000602'
const REV = 'a71a5000-0000-4000-8000-000000000603'
const LANG = 'kok'
// A also has a Hindi deck, so a card can be pointed at a language A learns.
const OTHER_LANG = 'hin'
const TEXT = 'State atlas phrase for cards'
const ID = { fwd: FWD, rev: REV } as const

const memberA: Actor = { name: 'A', sub: A }
const asA = () => memberA
const asB = (): Actor => ({ name: 'B', sub: B })
const asAdmin = (): Actor => ({ name: 'admin', sub: ADMIN })

const at = (over: State = {}): State => ({
	ph: 'both',
	fwd: 'active',
	rev: 'active',
	...over,
})

const ADD_PHRASE = `insert into phrase (id, lang, text, only_reverse, draft, added_by) values ($1, $2, $3, $4, false, $5)`
const insertCards = (directions: Array<'fwd' | 'rev'>) =>
	`insert into user_card (id, uid, phrase_id, lang, status, direction) values ${directions
		.map(
			(d, i) =>
				`($${i + 5}, $1, $2, $3, $4, '${d === 'fwd' ? 'forward' : 'reverse'}')`
		)
		.join(', ')}`
const ADD = (directions: Array<'fwd' | 'rev'>) => ({
	sql: insertCards(directions),
	params: [A, PH, LANG, 'active', ...directions.map((d) => ID[d])],
})

// The app writes one status to every card of the phrase: by uid and phrase
// when there are two cards, by id when there is one.
const setStatus = (status: string | null) => (db: ActorDb, st: State) => {
	const held = (['fwd', 'rev'] as const).filter((d) => st[d] !== 'none')
	if (held.length === 2)
		return db(
			`update user_card set status = $3 where uid = $1 and phrase_id = $2`,
			[A, PH, status]
		)
	if (held.length === 1)
		return db(`update user_card set status = $2 where id = $1`, [
			ID[held[0]],
			status,
		])
	return db(`update user_card set status = $2 where id = $1`, [FWD, status])
}

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	async stage(db, st) {
		await db.withoutTriggers(async () => {
			await db.query(
				`insert into user_deck (uid, lang) values ($1, $2), ($1, $3)`,
				[A, LANG, OTHER_LANG]
			)
			if (st.ph !== 'none')
				await db.query(
					`insert into phrase (id, lang, text, only_reverse, added_by) values ($1, $2, $3, $4, $5)`,
					[PH, LANG, TEXT, st.ph === 'onlyrev', A]
				)
			for (const d of ['fwd', 'rev'] as const)
				if (st[d] !== 'none')
					await db.query(
						`insert into user_card (id, uid, phrase_id, lang, status, direction) values ($1, $2, $3, $4, $5, $6)`,
						[
							ID[d],
							A,
							PH,
							LANG,
							st[d] === 'null' ? null : st[d],
							d === 'fwd' ? 'forward' : 'reverse',
						]
					)
		})
	},

	async read(db, before) {
		const phrase = (
			await db.query(`select only_reverse from phrase where id = $1`, [PH])
		).rows[0]
		const cards = (
			await db.query(
				`select direction, status from user_card where uid = $1 and phrase_id = $2`,
				[A, PH]
			)
		).rows
		const of = (direction: string) => {
			const card = cards.find((c) => c.direction === direction)
			return card ? (card.status ?? 'null') : 'none'
		}
		return {
			...before,
			ph: phrase ? (phrase.only_reverse ? 'onlyrev' : 'both') : 'none',
			fwd: of('forward'),
			rev: of('reverse'),
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		AddA: {
			as: asA,
			run(db, st) {
				const { sql, params } = ADD(
					st.ph === 'onlyrev' ? ['rev'] : ['fwd', 'rev']
				)
				return db(sql, params)
			},
		},
		// addPhrasesToDeck: one insert of the missing directions and one update
		// of the skipped cards, sent together.
		AddMissingA: {
			as: asA,
			async run(db, st) {
				const wanted =
					st.ph === 'onlyrev' ? (['rev'] as const) : (['fwd', 'rev'] as const)
				const missing = wanted.filter((d) => st[d] === 'none')
				const skipped = wanted.filter((d) => st[d] === 'skipped')
				let last = await db('select 1')
				if (missing.length) {
					const { sql, params } = ADD([...missing])
					last = await db(sql, params)
				}
				if (skipped.length === 2)
					last = await db(
						`update user_card set status = 'active' where uid = $1 and phrase_id = $2`,
						[A, PH]
					)
				else if (skipped.length === 1)
					last = await db(
						`update user_card set status = 'active' where id = $1`,
						[ID[skipped[0]]]
					)
				return last
			},
		},
		SetActiveA: { as: asA, run: (db, st) => setStatus('active')(db, st) },
		SetLearnedA: { as: asA, run: (db, st) => setStatus('learned')(db, st) },
		SetSkippedA: { as: asA, run: (db, st) => setStatus('skipped')(db, st) },
		AddPhrase: {
			as: asA,
			scope: (st) => st.ph === 'none',
			run: (db) => db(ADD_PHRASE, [PH, LANG, TEXT, false, A]),
		},
		AddPhraseOnlyReverse: {
			as: asA,
			scope: (st) => st.ph === 'none',
			run: (db) => db(ADD_PHRASE, [PH, LANG, TEXT, true, A]),
		},
	},

	offSpec: {
		ClearStatusA: {
			intent: 'Every card has a defined status (section 4).',
			as: asA,
			run: (db) =>
				db(
					`update user_card set status = null where uid = $1 and phrase_id = $2`,
					[A, PH]
				),
		},
		SetForwardOnlyA: {
			intent: 'The two directions of a phrase share one status (section 4).',
			as: asA,
			run: (db) =>
				db(`update user_card set status = 'learned' where id = $1`, [FWD]),
		},
		AddForwardA: {
			intent:
				'A card matches its phrase: an only_reverse phrase has no forward card (section 4).',
			as: asA,
			scope: (st) => st.fwd === 'none',
			run: (db) => {
				const { sql, params } = ADD(['fwd'])
				return db(sql, params)
			},
		},
		FlipDirectionA: {
			intent: "A card's direction is fixed (section 4).",
			as: asA,
			scope: (st) => st.fwd === 'none',
			run: (db) =>
				db(`update user_card set direction = 'forward' where id = $1`, [REV]),
		},
		ToggleOnlyReverseAdmin: {
			intent:
				'A card matches its phrase (section 4). The app never changes only_reverse after the phrase is added; the admin update policy allows it.',
			as: asAdmin,
			run: (db) =>
				db(`update phrase set only_reverse = not only_reverse where id = $1`, [
					PH,
				]),
		},
		EraseCardsA: {
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md).',
			as: asA,
			run: (db) =>
				db(`delete from user_card where uid = $1 and phrase_id = $2`, [A, PH]),
		},
		SetStatusForA: {
			intent: "Nobody changes another person's card.",
			as: asB,
			run: (db) =>
				db(
					`update user_card set status = 'skipped' where uid = $1 and phrase_id = $2`,
					[A, PH]
				),
		},
		AddCardsForA: {
			intent: "Nobody adds a card in another person's name.",
			as: asB,
			scope: (st) => st.ph !== 'none' && st.fwd === 'none' && st.rev === 'none',
			run: (db) => {
				const { sql, params } = ADD(['fwd', 'rev'])
				return db(sql, params)
			},
		},
	},

	tables: [
		{
			table: 'user_card',
			actor: memberA,
			insert: {
				from: at({ fwd: 'none', rev: 'none' }),
				// The dropdown also sends created_at and updated_at.
				row: {
					id: FWD,
					uid: A,
					phrase_id: PH,
					lang: LANG,
					status: 'active',
					direction: 'forward',
					created_at: new Date().toISOString(),
					updated_at: new Date().toISOString(),
				},
			},
			update: {
				from: at(),
				where: { id: FWD },
				declared: ['status', 'updated_at'],
			},
		},
	],

	probes: [
		{
			name: 'Add cards in a language other than the phrase',
			intent:
				"Open question: whether a card may be in another language than its phrase. The app sends the phrase's lang with every card.",
			from: at({ fwd: 'none', rev: 'none' }),
			consequence:
				"A holds cards of a Konkani phrase in the Hindi deck. Nothing ties user_card.lang to phrase.lang; the only check is that A has a deck in the card's language.",
			async run(step) {
				const added = await step(
					memberA,
					'adds both cards of the Konkani phrase with lang hin',
					insertCards(['fwd', 'rev']),
					[A, PH, OTHER_LANG, 'active', FWD, REV]
				)
				return !added.ok
			},
		},
		{
			name: 'Move a card to another language than its phrase',
			intent:
				"Open question: whether a card may be in another language than its phrase. The app never changes a card's lang.",
			from: at(),
			consequence:
				'The forward card of a Konkani phrase is now in the Hindi deck and its reverse card in the Konkani deck.',
			async run(step) {
				const moved = await step(
					memberA,
					'changes the forward card to lang hin',
					`update user_card set lang = $2 where id = $1`,
					[FWD, OTHER_LANG]
				)
				return !(moved.ok && moved.rows > 0)
			},
		},
		{
			name: 'Flip the direction of a card that has reviews',
			intent: "A card's direction is fixed (section 4).",
			from: at({ ph: 'onlyrev', fwd: 'none' }),
			consequence:
				'The reverse card is now a forward card, and its reviews point at a direction the card no longer has.',
			async run(step) {
				const session = await step(
					memberA,
					'starts a review session',
					`insert into user_review_session (lang, day_session) values ($1, current_date)`,
					[LANG]
				)
				const review = await step(
					memberA,
					'reviews the reverse card',
					`insert into user_card_review (score, day_session, lang, phrase_id, direction, stage) values (3, current_date, $1, $2, 'reverse', 1)`,
					[LANG, PH]
				)
				if (!session.ok || !review.ok) return true
				const flip = await step(
					memberA,
					'changes the reviewed card to forward',
					`update user_card set direction = 'forward' where id = $1`,
					[REV]
				)
				return !(flip.ok && flip.rows > 0)
			},
		},
	],
} satisfies Adapter
