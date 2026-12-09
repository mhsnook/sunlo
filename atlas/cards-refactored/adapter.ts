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
]

// Kept from the current adapter: the probe of a reviewed card's direction.
const flip = current.probes!.filter((p) => p.name.startsWith('Flip'))

// Writing one card apart from the other, and writing "learned", are left to the
// app, so they are not here.
const { SetForwardOnlyA, ToggleOnlyReverseAdmin, ...kept } = current.offSpec!
void SetForwardOnlyA
const offSpec = {
	...kept,
	ToggleOnlyReverseAdmin: {
		...ToggleOnlyReverseAdmin,
		intent: "An admin cannot change a phrase's only_reverse.",
	},
}

export default {
	...current,
	async stage(db, st) {
		await current.stage(db, { ...st, ph: base(String(st.ph)) })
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
		return phrase?.archived ? { ...st, ph: `${st.ph}Archived` } : st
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
		// One insert of the missing directions, with the status of the card A
		// already holds. Nothing else is written.
		AddMissingA: {
			as: () => memberA,
			run(db, st) {
				const wanted = String(st.ph).startsWith('onlyrev')
					? (['rev'] as const)
					: (['fwd', 'rev'] as const)
				const missing = wanted.filter((d) => st[d] === 'none')
				if (!missing.length) return db('select 1')
				const held = (['fwd', 'rev'] as const).find((d) => st[d] !== 'none')
				const status = held ? st[held] : 'active'
				const { sql, params } = insertCards(
					[...missing],
					status === 'null' ? null : String(status)
				)
				return db(sql, params)
			},
		},
		HeartA: current.actions.SetActiveA,
		BuryA: current.actions.SetSkippedA,
	},
	offSpec,
	probes: [...rules, ...flip],
} satisfies Adapter
