import type { Actor, Adapter, AdminDb, Probe, State, Step } from 'state-atlas'
import current from '../cards/adapter.ts'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const PH = 'a71a5000-0000-4000-8000-000000000601'
const FWD = 'a71a5000-0000-4000-8000-000000000602'
const REV = 'a71a5000-0000-4000-8000-000000000603'
const MOVED = 'a71a5000-0000-4000-8000-000000000604'
const LANG = 'kok'
const ID = { fwd: FWD, rev: REV } as const
const memberA: Actor = { name: 'A', sub: A }

const at = (over: State = {}): State => ({
	ph: 'both',
	fwd: 'active',
	rev: 'active',
	reviewed: 'no',
	...over,
})

// The current adapter knows only a live phrase; the archived flag is staged and
// read here.
const base = (ph: string) => ph.replace('Archived', '')

const insertCards = (
	directions: Array<'fwd' | 'rev'>,
	status: string | null
) => ({
	sql: `insert into user_card (id, uid, phrase_id, lang, status, direction) values ${directions
		.map(
			(d, i) =>
				`($${i + 5}, $1, $2, $3, $4, '${d === 'fwd' ? 'forward' : 'reverse'}')`
		)
		.join(', ')}`,
	params: [A, PH, LANG, status, ...directions.map((d) => ID[d])],
})

const cardOf = async (db: AdminDb, id: string) =>
	(
		await db.query(
			`select c.lang, c.created_at, c.created_at <= now() as not_later, p.lang as phrase_lang
			from user_card c join phrase p on p.id = c.phrase_id where c.id = $1`,
			[id]
		)
	).rows[0] as
		| {
				lang: string
				created_at: Date
				not_later: boolean
				phrase_lang: string
		  }
		| undefined

// A review of the card in `direction`, in today's session.
const REVIEW = `insert into user_card_review (uid, score, day_session, lang, phrase_id, direction, stage) values ($1, 3, current_date, $2, $3, $4, 1)`
const SESSION = `insert into user_review_session (uid, lang, day_session) values ($1, $2, current_date) on conflict do nothing`

// The status a card has after addPhrasesToDeck: a skipped card comes back.
const afterAdding = (status: unknown) =>
	status === 'skipped' ? 'active' : String(status)

const rules: Array<Probe> = [
	{
		name: 'Change the id and the created_at of a card',
		intent: 'No update changes id or created_at.',
		from: at(),
		consequence: "A's card has a new id or a new created_at.",
		async run(step: Step, db: AdminDb) {
			const before = await cardOf(db, FWD)
			await step(
				memberA,
				'sets the card created_at to 2000-01-01',
				`update user_card set created_at = '2000-01-01' where id = $1`,
				[FWD]
			)
			await step(
				memberA,
				'gives the card a new id',
				`update user_card set id = $2 where id = $1`,
				[FWD, MOVED]
			)
			const after = await cardOf(db, FWD)
			return (
				!!after && after.created_at.getTime() === before!.created_at.getTime()
			)
		},
	},
	{
		name: 'Add cards dated in the future',
		intent: 'created_at is never later than server time.',
		from: at({ fwd: 'none', rev: 'none' }),
		consequence: "A's new card has a created_at later than the server's time.",
		async run(step: Step, db: AdminDb) {
			const out = await step(
				memberA,
				'adds both cards with created_at in 2126',
				`insert into user_card (id, uid, phrase_id, lang, status, direction, created_at)
					values ($1, $3, $4, $5, 'active', 'forward', '2126-01-01'), ($2, $3, $4, $5, 'active', 'reverse', '2126-01-01')`,
				[FWD, REV, A, PH, LANG]
			)
			if (!out.ok) return true
			return (await cardOf(db, FWD))!.not_later
		},
	},
	{
		name: 'Add cards in a language other than the phrase',
		intent:
			"A card's language is its phrase's language: the database sets it on insert.",
		from: at({ fwd: 'none', rev: 'none' }),
		consequence: 'A holds a card of a Konkani phrase in the Hindi deck.',
		async run(step: Step, db: AdminDb) {
			const out = await step(
				memberA,
				'adds both cards of the Konkani phrase with lang hin',
				insertCards(['fwd', 'rev'], 'active').sql,
				[A, PH, 'hin', 'active', FWD, REV]
			)
			if (!out.ok) return true
			const card = (await cardOf(db, FWD))!
			return card.lang === card.phrase_lang
		},
	},
	{
		name: 'Move a card to another language than its phrase',
		intent: "A card's language is its phrase's language.",
		from: at(),
		consequence:
			'The forward card of a Konkani phrase is now in the Hindi deck.',
		async run(step: Step, db: AdminDb) {
			await step(
				memberA,
				'changes the forward card to lang hin',
				`update user_card set lang = 'hin' where id = $1`,
				[FWD]
			)
			const card = (await cardOf(db, FWD))!
			return card.lang === card.phrase_lang
		},
	},
	{
		name: 'Move a card to another phrase',
		intent: "A card's phrase does not change.",
		from: at(),
		consequence:
			"A's forward card now belongs to another phrase, with the status and history it had for the first.",
		async run(step: Step, db: AdminDb) {
			await db.query(
				`insert into phrase (id, lang, text, only_reverse, added_by) values ($1, $2, 'State atlas phrase for cards, second', false, $3)`,
				[MOVED, LANG, A]
			)
			await step(
				memberA,
				'points the forward card at the second phrase',
				`update user_card set phrase_id = $2 where id = $1`,
				[FWD, MOVED]
			)
			const card = (
				await db.query(`select phrase_id from user_card where id = $1`, [FWD])
			).rows[0]
			return card?.phrase_id === PH
		},
	},
]

// Kept from the current adapter: the probe of a reviewed card's direction.
// Its review is staged by the probe itself.
const flip = current
	.probes!.filter((p) => p.name.startsWith('Flip'))
	.map((p) => Object.assign({}, p, { from: { reviewed: 'no', ...p.from } }))

// The current adapter's states have no reviewed.
const [cardTable] = current.tables!
const tables = [
	Object.assign({}, cardTable, {
		insert: Object.assign({}, cardTable.insert, {
			from: at({ fwd: 'none', rev: 'none' }),
		}),
		update: Object.assign({}, cardTable.update, { from: at() }),
		// Un-hearting a card with no reviews deletes it.
		deletes: true,
	}),
]

const { SetForwardOnlyA, ToggleOnlyReverseAdmin, EraseCardsA, ...kept } =
	current.offSpec!
const offSpec = {
	...kept,
	SetForwardOnlyA: {
		...SetForwardOnlyA,
		intent: 'The two directions of a phrase share one status.',
	},
	ToggleOnlyReverseAdmin: {
		...ToggleOnlyReverseAdmin,
		intent: "An admin cannot change a phrase's only_reverse.",
	},
	// Deleting a card with no reviews is the app's un-heart.
	EraseCardsA: {
		...EraseCardsA,
		intent: 'A card with reviews is never deleted.',
		scope: (st: State) => st.reviewed === 'yes',
	},
}

export default {
	...current,
	async stage(db, st) {
		await current.stage(db, { ...st, ph: base(String(st.ph)) })
		if (st.reviewed === 'yes')
			await db.withoutTriggers(async () => {
				const direction = st.fwd !== 'none' ? 'forward' : 'reverse'
				await db.query(SESSION, [A, LANG])
				await db.query(REVIEW, [A, LANG, PH, direction])
			})
		if (String(st.ph).endsWith('Archived'))
			await db.withoutTriggers(() =>
				db.query(`update phrase set archived = true where id = $1`, [PH])
			)
	},
	async read(db, before) {
		const st = await current.read(db, before)
		const phrase = (
			await db.query(`select archived from phrase where id = $1`, [PH])
		).rows[0]
		const reviews = (
			await db.query(
				`select count(*)::int as n from user_card_review where uid = $1 and phrase_id = $2`,
				[A, PH]
			)
		).rows[0].n
		return {
			...st,
			ph: phrase?.archived ? `${st.ph}Archived` : st.ph,
			reviewed: reviews > 0 ? 'yes' : 'no',
		}
	},
	actions: {
		AddPhrase: current.actions.AddPhrase,
		AddPhraseOnlyReverse: current.actions.AddPhraseOnlyReverse,
		ArchivePhraseAdmin: {
			as: () => ({
				name: 'admin',
				sub: 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0',
			}),
			run: (db) => db(`update phrase set archived = true where id = $1`, [PH]),
		},
		UnarchivePhraseAdmin: {
			as: () => ({
				name: 'admin',
				sub: 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0',
			}),
			run: (db) => db(`update phrase set archived = false where id = $1`, [PH]),
		},
		AddA: {
			as: () => memberA,
			run(db, st) {
				const { sql, params } = insertCards(
					String(st.ph).startsWith('onlyrev') ? ['rev'] : ['fwd', 'rev'],
					'active'
				)
				return db(sql, params)
			},
		},
		// addPhrasesToDeck: one insert of the missing directions, with the
		// status the held card ends with, and one update of the skipped cards.
		AddMissingA: {
			as: () => memberA,
			async run(db, st) {
				const wanted = String(st.ph).startsWith('onlyrev')
					? (['rev'] as const)
					: (['fwd', 'rev'] as const)
				const missing = wanted.filter((d) => st[d] === 'none')
				const held = (['fwd', 'rev'] as const).filter((d) => st[d] !== 'none')
				const skipped = held.filter((d) => st[d] === 'skipped')
				let last = await db('select 1')
				if (missing.length) {
					const status = held.length ? afterAdding(st[held[0]]) : 'active'
					const { sql, params } = insertCards(
						[...missing],
						status === 'null' ? null : status
					)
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
		HeartA: current.actions.SetActiveA,
		UnheartDeleteA: {
			as: () => memberA,
			run: (db) =>
				db(`delete from user_card where uid = $1 and phrase_id = $2`, [A, PH]),
		},
		UnheartSkipA: current.actions.SetSkippedA,
		UnheartLearnedA: current.actions.SetLearnedA,
		// The review page: today's session, then a review of an active card.
		ReviewA: {
			as: () => memberA,
			async run(db, st) {
				const direction =
					st.fwd === 'active' || (st.rev !== 'active' && st.fwd !== 'none')
						? 'forward'
						: 'reverse'
				await db(SESSION, [A, LANG])
				return db(REVIEW, [A, LANG, PH, direction])
			},
		},
	},
	offSpec,
	tables,
	probes: [...rules, ...flip],
} satisfies Adapter
