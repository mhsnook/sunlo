import type { Adapter, Actor, State } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const ADMIN = 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0'
// A seeded learner who is neither A nor B, as the phrase's author.
const AUTHOR = 'cf1f69ce-10fa-4059-8fd4-3c6dcef9ba18'
const PH = 'a71a5000-0000-4000-8000-000000000301'
const TR_A = 'a71a5000-0000-4000-8000-000000000302'
const TR_B = 'a71a5000-0000-4000-8000-000000000303'
const LANG = 'kok'
const TR_LANG = 'eng'
const TEXT = {
	A: 'State atlas translation by A',
	B: 'State atlas translation by B',
}

const asA = (): Actor => ({ name: 'A', sub: A })
const asB = (st: State): Actor => ({
	name: 'B',
	sub: B,
	anonymous: st.kindB === 'guest',
})
const asAdmin = (): Actor => ({ name: 'admin', sub: ADMIN })
const memberA = asA()
const memberB: Actor = { name: 'B', sub: B }

const at = (over: State = {}): State => ({
	ph: 'live',
	trA: 'none',
	trB: 'none',
	kindB: 'member',
	...over,
})

const INSERT = `insert into phrase_translation (id, phrase_id, lang, text, added_by) values ($1, $2, $3, $4, $5)`
const SET_ARCHIVED = `update phrase_translation set archived = $2 where id = $1`
const SET_PHRASE_ARCHIVED = `update phrase set archived = $2 where id = $1`

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	async stage(db, st) {
		await db.withoutTriggers(async () => {
			await db.query(
				`insert into phrase (id, lang, text, added_by, archived) values ($1, $2, 'State atlas phrase for translations', $3, $4)`,
				[PH, LANG, AUTHOR, st.ph === 'archived']
			)
			for (const [id, uid, text, v] of [
				[TR_A, A, TEXT.A, st.trA],
				[TR_B, B, TEXT.B, st.trB],
			])
				if (v !== 'none')
					await db.query(
						`insert into phrase_translation (id, phrase_id, lang, text, added_by, archived) values ($1, $2, $3, $4, $5, $6)`,
						[id, PH, TR_LANG, text, uid, v === 'archived']
					)
		})
	},

	async read(db, before) {
		const phrase = (
			await db.query(`select archived from phrase where id = $1`, [PH])
		).rows[0]
		if (!phrase) throw new Error('the phrase the model follows is gone')
		// A translation moved to another phrase no longer counts as one of this phrase.
		const rows = (
			await db.query(
				`select added_by, archived from phrase_translation where phrase_id = $1`,
				[PH]
			)
		).rows
		const of = (uid: string) => {
			const mine = rows.filter((r) => r.added_by === uid)
			if (mine.length > 1)
				throw new Error(
					'the model follows one translation per person, and there are now several'
				)
			return mine[0] ? (mine[0].archived ? 'archived' : 'live') : 'none'
		}
		if (rows.some((r) => r.added_by !== A && r.added_by !== B))
			throw new Error(
				'the phrase holds a translation by someone the model does not follow'
			)
		return {
			...before,
			ph: phrase.archived ? 'archived' : 'live',
			trA: of(A),
			trB: of(B),
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		AddA: {
			as: asA,
			scope: (st) => st.trA === 'none',
			run: (db) => db(INSERT, [TR_A, PH, TR_LANG, TEXT.A, A]),
		},
		AddB: {
			as: asB,
			scope: (st) => st.trB === 'none',
			run: (db) => db(INSERT, [TR_B, PH, TR_LANG, TEXT.B, B]),
		},
		ArchiveA: { as: asA, run: (db) => db(SET_ARCHIVED, [TR_A, true]) },
		UnarchiveA: { as: asA, run: (db) => db(SET_ARCHIVED, [TR_A, false]) },
		ArchiveB: { as: asB, run: (db) => db(SET_ARCHIVED, [TR_B, true]) },
		UnarchiveB: { as: asB, run: (db) => db(SET_ARCHIVED, [TR_B, false]) },
		AdminArchiveA: {
			as: asAdmin,
			run: (db) => db(SET_ARCHIVED, [TR_A, true]),
		},
		AdminUnarchiveA: {
			as: asAdmin,
			run: (db) => db(SET_ARCHIVED, [TR_A, false]),
		},
		ArchivePhraseAdmin: {
			as: asAdmin,
			run: (db) => db(SET_PHRASE_ARCHIVED, [PH, true]),
		},
		UnarchivePhraseAdmin: {
			as: asAdmin,
			run: (db) => db(SET_PHRASE_ARCHIVED, [PH, false]),
		},
	},

	offSpec: {
		ArchiveForA: {
			intent: 'Only the owner or an admin archives a translation.',
			as: asB,
			run: (db) => db(SET_ARCHIVED, [TR_A, true]),
		},
		UnarchiveForA: {
			intent: 'Only the owner or an admin restores a translation.',
			as: asB,
			run: (db) => db(SET_ARCHIVED, [TR_A, false]),
		},
		EraseOwnA: {
			intent: 'A translation is archived, never erased.',
			as: asA,
			run: (db) => db(`delete from phrase_translation where id = $1`, [TR_A]),
		},
		EraseAdmin: {
			intent: 'A translation is archived, never erased.',
			as: asAdmin,
			run: (db) => db(`delete from phrase_translation where id = $1`, [TR_A]),
		},
		AddForB: {
			intent: "Nobody adds a translation in another person's name.",
			as: asA,
			scope: (st) => st.trB === 'none',
			run: (db) => db(INSERT, [TR_B, PH, TR_LANG, TEXT.B, B]),
		},
	},

	tables: [
		{
			table: 'phrase_translation',
			actor: memberA,
			insert: {
				from: at(),
				row: {
					id: TR_A,
					phrase_id: PH,
					lang: TR_LANG,
					text: TEXT.A,
					added_by: A,
				},
			},
			update: {
				from: at({ trA: 'live' }),
				where: { id: TR_A },
				declared: ['text', 'archived'],
			},
		},
	],

	probes: [
		{
			name: 'Add the text of an archived translation again',
			intent:
				"An archived translation's text cannot be added to its phrase again in the same language, by its owner or anyone else: unique_text_phrase_lang covers archived rows.",
			from: at({ trA: 'archived' }),
			consequence:
				'A second live translation with the same text now sits beside the archived one.',
			async run(step, db) {
				const again = 'a71a5000-0000-4000-8000-000000000304'
				const own = await step(
					memberA,
					'adds the text of their archived translation again',
					INSERT,
					[again, PH, TR_LANG, TEXT.A, A]
				)
				const other = await step(
					memberB,
					"adds the text of A's archived translation",
					INSERT,
					[TR_B, PH, TR_LANG, TEXT.A, B]
				)
				// read() follows one translation per person
				await db.query(
					`delete from phrase_translation where id = any($1::uuid[])`,
					[[again, TR_B]]
				)
				return !own.ok && !other.ok
			},
		},
		{
			name: "An admin's archive sticks",
			intent: "An admin's archive sticks (§7).",
			from: at({ trA: 'live' }),
			consequence:
				'A restored the translation the admin archived, and it is public again. Nothing on the row records that an admin archived it.',
			async run(step) {
				const archived = await step(
					asAdmin(),
					"archives A's translation",
					SET_ARCHIVED,
					[TR_A, true]
				)
				if (!archived.ok) return true
				const restored = await step(
					memberA,
					'restores it from the translations dialog',
					SET_ARCHIVED,
					[TR_A, false]
				)
				return !(restored.ok && restored.rows > 0)
			},
		},
	],
} satisfies Adapter
