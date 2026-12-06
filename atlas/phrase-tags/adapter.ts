import type { Adapter, Actor, Outcome, State } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const ADMIN = 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0'
// A seeded kok phrase added by neither A nor B.
const PHRASE = 'a417afc8-6c80-4589-a314-55ac756b28f1'
const LANG = 'kok'
const NAME = 'state atlas tag'
const TAG = 'a71a5000-0000-4000-8000-000000000701'
// A second id for the same name, as a second client makes one.
const TAG_AGAIN = 'a71a5000-0000-4000-8000-000000000702'
const LIVE = 'a71a5000-0000-4000-8000-000000000703'
const GONE = {
	A: 'a71a5000-0000-4000-8000-000000000704',
	B: 'a71a5000-0000-4000-8000-000000000705',
}
const NEW_LINK = {
	A: 'a71a5000-0000-4000-8000-000000000706',
	B: 'a71a5000-0000-4000-8000-000000000707',
}

// A tag in another language than the phrase, and A's link of it to the phrase.
const OTHER_TAG = 'a71a5000-0000-4000-8000-000000000708'
const OTHER_LINK = 'a71a5000-0000-4000-8000-000000000709'

const memberA: Actor = { name: 'A', sub: A }
const memberB: Actor = { name: 'B', sub: B }
const asA = () => memberA
const asB = (st: State): Actor => ({
	name: 'B',
	sub: B,
	anonymous: st.kindB === 'guest',
})
const asAdmin = (): Actor => ({ name: 'admin', sub: ADMIN })

const at = (over: State = {}): State => ({
	tag: 'made',
	live: 'none',
	goneA: 'no',
	goneB: 'no',
	kindB: 'member',
	...over,
})

const INSERT_TAG = `insert into tag (id, name, lang, added_by) values ($1, $2, $3, $4)`
const INSERT_LINK = `insert into phrase_tag (id, phrase_id, tag_id, added_by) values ($1, $2, $3, $4)`
const REMOVE = `update phrase_tag set deleted = true where id in ($1)`

type Db = (sql: string, params?: Array<unknown>) => Promise<Outcome>

// addTagsAction: the new tag first, and the links only if that went through.
const addNewTag = async (db: Db, who: 'A' | 'B', uid: string) => {
	const made = await db(INSERT_TAG, [TAG, NAME, LANG, uid])
	if (!made.ok) return made
	return db(INSERT_LINK, [NEW_LINK[who], PHRASE, TAG, uid])
}

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	async stage(db, st) {
		if (st.tag === 'none') return
		await db.withoutTriggers(async () => {
			await db.query(INSERT_TAG, [TAG, NAME, LANG, A])
			const link = (id: string, uid: string, deleted: boolean) =>
				db.query(
					`insert into phrase_tag (id, phrase_id, tag_id, added_by, deleted) values ($1, $2, $3, $4, $5)`,
					[id, PHRASE, TAG, uid, deleted]
				)
			if (st.live !== 'none') await link(LIVE, st.live === 'A' ? A : B, false)
			if (st.goneA === 'yes') await link(GONE.A, A, true)
			if (st.goneB === 'yes') await link(GONE.B, B, true)
		})
	},

	async read(db, before) {
		const tags = (
			await db.query(`select id from tag where name = $1 and lang = $2`, [
				NAME,
				LANG,
			])
		).rows
		if (tags.length === 0)
			return { ...before, tag: 'none', live: 'none', goneA: 'no', goneB: 'no' }
		const links = (
			await db.query(
				`select added_by, deleted from phrase_tag where tag_id = $1 and phrase_id = $2`,
				[tags[0].id, PHRASE]
			)
		).rows
		const live = links.filter((l) => !l.deleted)
		if (live.length > 1)
			throw new Error(
				'the model follows one live link, and there are now several'
			)
		const gone = (uid: string) =>
			links.some((l) => l.deleted && l.added_by === uid) ? 'yes' : 'no'
		if (links.some((l) => l.added_by !== A && l.added_by !== B))
			throw new Error('a link by someone the model does not follow')
		return {
			...before,
			tag: 'made',
			live: live[0] ? (live[0].added_by === A ? 'A' : 'B') : 'none',
			goneA: gone(A),
			goneB: gone(B),
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		AddNewTagA: { as: asA, run: (db) => addNewTag(db, 'A', A) },
		AddNewTagB: { as: asB, run: (db) => addNewTag(db, 'B', B) },
		AddA: {
			as: asA,
			run: (db) => db(INSERT_LINK, [NEW_LINK.A, PHRASE, TAG, A]),
		},
		AddB: {
			as: asB,
			run: (db) => db(INSERT_LINK, [NEW_LINK.B, PHRASE, TAG, B]),
		},
		RemoveAdmin: { as: asAdmin, run: (db) => db(REMOVE, [LIVE]) },
	},

	offSpec: {
		RemoveOwnA: {
			intent:
				'Open question: the update policy is named for taggers and lets the person who added a link remove it, but the app shows the remove button only on the admin phrase page.',
			as: asA,
			scope: (st) => st.live === 'A',
			run: (db) => db(REMOVE, [LIVE]),
		},
		RemoveForA: {
			intent: 'Only the person who added a link, or an admin, removes it.',
			as: asB,
			scope: (st) => st.live === 'A',
			run: (db) => db(REMOVE, [LIVE]),
		},
		RestoreOwnA: {
			intent:
				"Open question: can a tagger undo an admin's removal? The update policy lets the person who added a link set deleted back to false, and nothing in the app does. Section 9 only requires that a restore not duplicate a live link.",
			as: asA,
			run: (db) =>
				db(`update phrase_tag set deleted = false where id = $1`, [GONE.A]),
		},
		EraseAdmin: {
			intent:
				'Nothing is hard-deleted (section 9; docs/database.md). The admin delete policy on phrase_tag remains.',
			as: asAdmin,
			run: (db) =>
				db(`delete from phrase_tag where phrase_id = $1 and tag_id = $2`, [
					PHRASE,
					TAG,
				]),
		},
		EraseOwnA: {
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md).',
			as: asA,
			run: (db) =>
				db(`delete from phrase_tag where phrase_id = $1 and added_by = $2`, [
					PHRASE,
					A,
				]),
		},
		AddForA: {
			intent: "Nobody tags a phrase in another person's name.",
			as: asB,
			run: (db) => db(INSERT_LINK, [NEW_LINK.A, PHRASE, TAG, A]),
		},
	},

	tables: [
		{
			table: 'phrase_tag',
			actor: memberA,
			insert: {
				from: at(),
				row: { id: NEW_LINK.A, phrase_id: PHRASE, tag_id: TAG, added_by: A },
			},
			update: {
				from: at({ live: 'A' }),
				where: { id: LIVE },
				declared: ['deleted'],
			},
		},
		{
			table: 'tag',
			actor: memberA,
			insert: {
				from: at({ tag: 'none' }),
				row: { id: TAG, name: NAME, lang: LANG, added_by: A },
			},
		},
	],

	probes: [
		{
			name: 'Tag a phrase with a tag of another language',
			intent:
				"Open question: whether a phrase's tags must be in the phrase's language. The tags dialog lists and creates tags in the phrase's language only.",
			from: at(),
			consequence:
				'The Konkani phrase carries a Hindi tag. Nothing ties tag.lang to phrase.lang.',
			async run(step) {
				const made = await step(memberA, 'creates a Hindi tag', INSERT_TAG, [
					OTHER_TAG,
					NAME,
					'hin',
					A,
				])
				if (!made.ok) return true
				const linked = await step(
					memberA,
					'adds the Hindi tag to the Konkani phrase',
					INSERT_LINK,
					[OTHER_LINK, PHRASE, OTHER_TAG, A]
				)
				return !linked.ok
			},
		},
	],

	async races(connect, { become, attempt, say }) {
		const admin = await connect()
		const clean = async () => {
			await admin.query(`delete from phrase_tag where tag_id = $1`, [TAG])
			await admin.query(`delete from tag where name = $1 and lang = $2`, [
				NAME,
				LANG,
			])
		}
		const overlap = async (
			title: string,
			setup: () => Promise<unknown>,
			first: [string, Array<unknown>],
			second: [string, Array<unknown>]
		) => {
			await clean()
			await setup()
			const early = await connect()
			const late = await connect()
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
			await late.query(o2.ok ? 'commit' : 'rollback')
			if (!waited) await early.query('commit')
			const tags = (
				await admin.query(`select id from tag where name = $1 and lang = $2`, [
					NAME,
					LANG,
				])
			).rows.length
			const links = (
				await admin.query(
					`select added_by from phrase_tag where phrase_id = $1 and not deleted and tag_id in (select id from tag where name = $2 and lang = $3)`,
					[PHRASE, NAME, LANG]
				)
			).rows
			const accepted = [o1, o2].filter((o) => o.ok).length
			return {
				title,
				order: waited
					? "A's insert runs; B's waits for it; A commits; B's statement finishes"
					: "A's insert runs; B's insert runs and finishes; A commits",
				outcomes: { A: say(o1), B: say(o2) },
				after: at({
					live: links[0] ? (links[0].added_by === A ? 'A' : 'B') : 'none',
				}),
				held: accepted === 1 && tags === 1 && links.length <= 1,
				consequence: `${tags} tag row(s) of the name and ${links.length} live link(s) to the phrase.`,
			}
		}
		try {
			return [
				await overlap(
					'A and B add the same existing tag to the phrase at once',
					() => admin.query(INSERT_TAG, [TAG, NAME, LANG, A]),
					[INSERT_LINK, [NEW_LINK.A, PHRASE, TAG, A]],
					[INSERT_LINK, [NEW_LINK.B, PHRASE, TAG, B]]
				),
				await overlap(
					'A and B create a tag with the same name at once',
					async () => undefined,
					[INSERT_TAG, [TAG, NAME, LANG, A]],
					[INSERT_TAG, [TAG_AGAIN, NAME, LANG, B]]
				),
			]
		} finally {
			await clean()
		}
	},
} satisfies Adapter
