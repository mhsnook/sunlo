import type { Adapter, Actor, State } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const ADMIN = 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0'
const PH = 'a71a5000-0000-4000-8000-000000000201'
const LANG = 'kok'
const TEXT = 'State atlas phrase'
const FLUENT = JSON.stringify([{ lang: LANG, level: 'fluent' }])

const asA = (): Actor => ({ name: 'A', sub: A })
const asB = (st: State): Actor => ({
	name: 'B',
	sub: B,
	anonymous: st.kindB === 'guest',
})
const asAdmin = (): Actor => ({ name: 'admin', sub: ADMIN })
const memberA = asA()
const admin = asAdmin()

const at = (over: State = {}): State => ({
	ph: 'final',
	arch: 'no',
	kindB: 'member',
	fluentB: 'no',
	...over,
})

const INSERT = `insert into phrase (id, lang, text, only_reverse, draft, added_by) values ($1, $2, $3, false, $4, $5)`
const CONFIRM = `select confirm_draft_phrase($1)`
const SET_ARCHIVED = `update phrase set archived = $2 where id = $1`
const SET_LANGUAGES = `update user_profile set languages_known = $2::jsonb where uid = $1`

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	async stage(db, st) {
		await db.withoutTriggers(async () => {
			// B's profile row comes from the seeds; the trial's rollback undoes this.
			await db.query(
				`update user_profile set languages_known = $2::jsonb where uid = $1`,
				[B, st.fluentB === 'yes' ? FLUENT : '[]']
			)
			if (st.ph !== 'none')
				await db.query(
					`insert into phrase (id, lang, text, added_by, draft, archived) values ($1, $2, $3, $4, $5, $6)`,
					[PH, LANG, TEXT, A, st.ph === 'draft', st.arch === 'yes']
				)
		})
	},

	async read(db, before) {
		const rows = (
			await db.query(
				`select draft, archived from phrase where id = $1 or (added_by = $2 and text = $3)`,
				[PH, A, TEXT]
			)
		).rows
		if (rows.length > 1)
			throw new Error(
				'the model follows one phrase by A, and there are now several'
			)
		const p = rows[0]
		const known = (
			await db.query(
				`select exists (select 1 from user_profile, jsonb_array_elements(languages_known) k
					where uid = $1 and k ->> 'lang' = $2 and k ->> 'level' = 'fluent') as fluent`,
				[B, LANG]
			)
		).rows[0].fluent as boolean
		return {
			...before,
			ph: p ? (p.draft ? 'draft' : 'final') : 'none',
			arch: p?.archived ? 'yes' : 'no',
			fluentB: known ? 'yes' : 'no',
		}
	},

	// Each statement is the one Sunlo's client sends for that action. Adding a
	// phrase also inserts its first translation; that insert is left out here.
	actions: {
		AddDraftA: {
			as: asA,
			scope: (st) => st.ph === 'none',
			run: (db) => db(INSERT, [PH, LANG, TEXT, true, A]),
		},
		AddFinalA: {
			as: asA,
			scope: (st) => st.ph === 'none',
			run: (db) => db(INSERT, [PH, LANG, TEXT, false, A]),
		},
		ConfirmB: { as: asB, run: (db) => db(CONFIRM, [PH]) },
		ConfirmAdmin: { as: asAdmin, run: (db) => db(CONFIRM, [PH]) },
		ArchiveAdmin: { as: asAdmin, run: (db) => db(SET_ARCHIVED, [PH, true]) },
		UnarchiveAdmin: {
			as: asAdmin,
			run: (db) => db(SET_ARCHIVED, [PH, false]),
		},
		SetFluentB: { as: asB, run: (db) => db(SET_LANGUAGES, [B, FLUENT]) },
		UnsetFluentB: { as: asB, run: (db) => db(SET_LANGUAGES, [B, '[]']) },
	},

	offSpec: {
		UndraftAdmin: {
			intent:
				'Open question (§6, "Decide"): whether an admin can put a phrase back into draft. The app never sends this.',
			as: asAdmin,
			run: (db) => db(`update phrase set draft = true where id = $1`, [PH]),
		},
		ConfirmDirectlyB: {
			intent:
				'A draft is confirmed only through confirm_draft_phrase, which checks fluency.',
			as: asB,
			run: (db) => db(`update phrase set draft = false where id = $1`, [PH]),
		},
		ConfirmOwnDirectlyA: {
			intent:
				'A draft is confirmed only through confirm_draft_phrase, which checks fluency.',
			as: asA,
			run: (db) => db(`update phrase set draft = false where id = $1`, [PH]),
		},
		ArchiveB: {
			intent: 'Only an admin archives a phrase.',
			as: asB,
			run: (db) => db(SET_ARCHIVED, [PH, true]),
		},
		ArchiveOwnA: {
			intent: 'Only an admin archives a phrase.',
			as: asA,
			run: (db) => db(SET_ARCHIVED, [PH, true]),
		},
		UnarchiveOwnA: {
			intent: 'Only an admin restores an archived phrase.',
			as: asA,
			run: (db) => db(SET_ARCHIVED, [PH, false]),
		},
		EraseA: {
			intent: 'A phrase is archived, never erased.',
			as: asA,
			run: (db) => db(`delete from phrase where id = $1`, [PH]),
		},
		EraseAdmin: {
			intent: 'A phrase is archived, never erased.',
			as: asAdmin,
			run: (db) => db(`delete from phrase where id = $1`, [PH]),
		},
		AddForA: {
			intent: "Nobody adds a phrase in another person's name.",
			as: asB,
			scope: (st) => st.ph === 'none',
			run: (db) => db(INSERT, [PH, LANG, TEXT, true, A]),
		},
	},

	tables: [
		{
			table: 'phrase',
			actor: memberA,
			insert: {
				from: at({ ph: 'none' }),
				row: {
					id: PH,
					lang: LANG,
					text: TEXT,
					only_reverse: false,
					draft: true,
					added_by: A,
				},
			},
		},
		{
			table: 'phrase',
			actor: admin,
			update: {
				from: at({ ph: 'draft' }),
				where: { id: PH },
				declared: ['text', 'archived'],
			},
		},
	],

	probes: [
		{
			name: 'Confirm a phrase that is not a draft',
			intent: 'confirm_draft_phrase confirms only drafts (§6).',
			from: at({ fluentB: 'yes' }),
			consequence:
				'The RPC returns the phrase as if it had confirmed it. The row does not change, except that its updated_at moves.',
			async run(step) {
				const o = await step(
					{ name: 'B', sub: B },
					'calls confirm_draft_phrase on a phrase that is already final',
					CONFIRM,
					[PH]
				)
				return !o.ok
			},
		},
		{
			name: 'Declare fluency as a guest, sign up, then confirm',
			intent:
				'Confirm rights need fluency that a registered account declared (§6).',
			from: at({ ph: 'draft', kindB: 'guest' }),
			consequence:
				'B declared fluency while anonymous, and the confirm went through as soon as B was a member. Signing up keeps the uid and the profile row, so the database cannot tell when the fluency was declared.',
			async run(step) {
				const guest: Actor = { name: 'B', sub: B, anonymous: true }
				const declared = await step(
					guest,
					'sets the phrase language to fluent in their profile while still a guest',
					SET_LANGUAGES,
					[B, FLUENT]
				)
				if (!declared.ok) return true
				// Signing up converts the anonymous account in place: same uid, is_anonymous false.
				const confirmed = await step(
					{ name: 'B', sub: B },
					'signs up, then confirms the draft',
					CONFIRM,
					[PH]
				)
				return !confirmed.ok
			},
		},
	],
} satisfies Adapter
