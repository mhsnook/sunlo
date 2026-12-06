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
	fluentA: 'no',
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
			// The profile rows come from the seeds; the trial's rollback undoes this.
			for (const [uid, v] of [
				[A, st.fluentA],
				[B, st.fluentB],
			])
				await db.query(
					`update user_profile set languages_known = $2::jsonb where uid = $1`,
					[uid, v === 'yes' ? FLUENT : '[]']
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
		const fluent = async (uid: string) =>
			(
				await db.query(
					`select exists (select 1 from user_profile, jsonb_array_elements(languages_known) k
						where uid = $1 and k ->> 'lang' = $2 and k ->> 'level' = 'fluent') as fluent`,
					[uid, LANG]
				)
			).rows[0].fluent
				? 'yes'
				: 'no'
		return {
			...before,
			ph: p ? (p.draft ? 'draft' : 'final') : 'none',
			arch: p?.archived ? 'yes' : 'no',
			fluentA: await fluent(A),
			fluentB: await fluent(B),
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
		ConfirmA: { as: asA, run: (db) => db(CONFIRM, [PH]) },
		ConfirmB: { as: asB, run: (db) => db(CONFIRM, [PH]) },
		ConfirmAdmin: { as: asAdmin, run: (db) => db(CONFIRM, [PH]) },
		ArchiveAdmin: { as: asAdmin, run: (db) => db(SET_ARCHIVED, [PH, true]) },
		UnarchiveAdmin: {
			as: asAdmin,
			run: (db) => db(SET_ARCHIVED, [PH, false]),
		},
		SetFluentA: { as: asA, run: (db) => db(SET_LANGUAGES, [A, FLUENT]) },
		UnsetFluentA: { as: asA, run: (db) => db(SET_LANGUAGES, [A, '[]']) },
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
			actor: memberA,
			update: {
				from: at({ ph: 'draft' }),
				where: { id: PH },
				declared: [],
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

	// confirm_draft_phrase reads the phrase without a lock, so an archive can
	// commit between its check and its update.
	async races(connect, { become, attempt, say }) {
		const owner = await connect()
		const early = await connect()
		const late = await connect()
		const clean = async () => {
			await owner.query(`delete from phrase where id = $1`, [PH])
			await owner.query(SET_LANGUAGES, [B, '[]'])
		}
		const fluentB: Actor = { name: 'B', sub: B }
		const archive = { who: admin, sql: SET_ARCHIVED, params: [PH, true] }
		const confirm = { who: fluentB, sql: CONFIRM, params: [PH] }
		const overlap = async (first: 'archive' | 'confirm') => {
			await clean()
			await owner.query(SET_LANGUAGES, [B, FLUENT])
			await owner.query(
				`insert into phrase (id, lang, text, added_by, draft) values ($1, $2, $3, $4, true)`,
				[PH, LANG, TEXT, A]
			)
			const [e, l] =
				first === 'archive' ? [archive, confirm] : [confirm, archive]
			await early.query('begin')
			await become(early, e.who)
			const o1 = await attempt(early, e.sql, e.params)
			await late.query('begin')
			await become(late, l.who)
			let settled = false
			const pending = attempt(late, l.sql, l.params).finally(
				() => (settled = true)
			)
			await new Promise((r) => setTimeout(r, 300))
			const waited = !settled
			if (waited) await early.query('commit')
			const o2 = await pending
			await late.query('commit')
			if (!waited) await early.query('commit')
			const row = (
				await owner.query(`select draft, archived from phrase where id = $1`, [
					PH,
				])
			).rows[0]
			const after = at({
				ph: row.draft ? 'draft' : 'final',
				arch: row.archived ? 'yes' : 'no',
				fluentB: 'yes',
			})
			const [ao, co] = first === 'archive' ? [o1, o2] : [o2, o1]
			// One after the other: archive then confirm leaves an archived draft
			// (the confirm is refused); confirm then archive leaves an archived final phrase.
			const serial =
				(after.ph === 'draft' && after.arch === 'yes' && ao.ok && !co.ok) ||
				(after.ph === 'final' && after.arch === 'yes' && ao.ok && co.ok)
			return {
				title:
					first === 'archive'
						? 'The admin archives while B confirms'
						: 'B confirms while the admin archives',
				order: waited
					? `${first === 'archive' ? 'the admin archives' : 'B confirms'} and holds the row; the other statement waits for it; the first commits; the second commits`
					: 'the two statements did not wait for each other',
				outcomes: { archive: say(ao), confirm: say(co) },
				after,
				held: serial,
				consequence:
					first === 'archive'
						? `confirm_draft_phrase checked the phrase before the archive committed, then waited on the row lock and confirmed it after. The end state, draft ${row.draft} and archived ${row.archived}, is the one confirming first and archiving second gives.`
						: `The archive waited for the confirm to commit. The end state, draft ${row.draft} and archived ${row.archived}, is the one confirming first and archiving second gives.`,
			}
		}
		try {
			return [await overlap('archive'), await overlap('confirm')]
		} finally {
			await clean()
		}
	},
} satisfies Adapter
