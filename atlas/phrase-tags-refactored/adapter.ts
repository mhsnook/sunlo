import type { Actor, Adapter, AdminDb, Probe, State, Step } from 'state-atlas'
import current from '../phrase-tags/adapter.ts'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const ADMIN = 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0'
// The seeded Konkani phrase the current adapter tags.
const PHRASE = 'a417afc8-6c80-4589-a314-55ac756b28f1'
const NAME = 'state atlas tag'
const TAG = 'a71a5000-0000-4000-8000-000000000701'
const LIVE = 'a71a5000-0000-4000-8000-000000000703'
const GONE = {
	A: 'a71a5000-0000-4000-8000-000000000704',
	B: 'a71a5000-0000-4000-8000-000000000705',
}
const NEW_LINK = 'a71a5000-0000-4000-8000-000000000706'
const OTHER_TAG = 'a71a5000-0000-4000-8000-000000000708'
const MOVED = 'a71a5000-0000-4000-8000-000000000710'
const NEW_TAG = 'a71a5000-0000-4000-8000-000000000711'

const memberA: Actor = { name: 'A', sub: A }
const admin: Actor = { name: 'admin', sub: ADMIN }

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

const rowOf = async (db: AdminDb, table: string, id: string) =>
	(
		await db.query(
			`select created_at, created_at <= now() as not_later from ${table} where id = $1`,
			[id]
		)
	).rows[0] as { created_at: Date; not_later: boolean } | undefined

const rules: Array<Probe> = [
	{
		name: 'Change the id and the created_at of a tag link',
		intent: 'No update changes id or created_at.',
		from: at({ live: 'A' }),
		consequence: "A's tag link has a new id or a new created_at.",
		async run(step: Step, db: AdminDb) {
			const before = await rowOf(db, 'phrase_tag', LIVE)
			await step(
				memberA,
				'sets the link created_at to 2000-01-01',
				`update phrase_tag set created_at = '2000-01-01' where id = $1`,
				[LIVE]
			)
			await step(
				memberA,
				'gives the link a new id',
				`update phrase_tag set id = $2 where id = $1`,
				[LIVE, MOVED]
			)
			const after = await rowOf(db, 'phrase_tag', LIVE)
			return (
				!!after && after.created_at.getTime() === before!.created_at.getTime()
			)
		},
	},
	{
		name: 'Add a tag and a link dated in the future',
		intent: 'created_at is never later than server time.',
		from: at({ tag: 'none' }),
		consequence:
			'A new tag or tag link has a created_at later than the server time.',
		async run(step: Step, db: AdminDb) {
			const tag = await step(
				memberA,
				'creates a tag with created_at in 2126',
				`insert into tag (id, name, lang, added_by, created_at) values ($1, $2, 'kok', $3, '2126-01-01')`,
				[TAG, NAME, A]
			)
			const link = await step(
				memberA,
				'links it with created_at in 2126',
				`insert into phrase_tag (id, phrase_id, tag_id, added_by, created_at) values ($1, $2, $3, $4, '2126-01-01')`,
				[NEW_LINK, PHRASE, TAG, A]
			)
			const tagOk = !tag.ok || (await rowOf(db, 'tag', TAG))!.not_later
			const linkOk =
				!link.ok || (await rowOf(db, 'phrase_tag', NEW_LINK))!.not_later
			return tagOk && linkOk
		},
	},
	{
		name: 'Tag an archived phrase',
		intent: 'No new row references an archived phrase.',
		from: at(),
		consequence: 'An archived phrase has a new tag link.',
		async run(step: Step) {
			const archived = await step(
				admin,
				'archives the phrase',
				`update phrase set archived = true where id = $1`,
				[PHRASE]
			)
			if (!archived.ok) return true
			const linked = await step(
				memberA,
				'adds the tag to the archived phrase',
				INSERT_LINK,
				[NEW_LINK, PHRASE, TAG, A]
			)
			return !linked.ok
		},
	},
	{
		name: 'Tag a phrase with a tag of another language',
		intent: "A phrase's tags are in the phrase's language.",
		from: at(),
		consequence: 'The Konkani phrase carries a Hindi tag.',
		async run(step: Step) {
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
				[NEW_TAG, PHRASE, OTHER_TAG, A]
			)
			return !linked.ok
		},
	},
]

const { RemoveOwnA, RestoreOwnA, RemoveForA, ...kept } = current.offSpec!
const [links, ...others] = current.tables!

export default {
	...current,
	actions: {
		...current.actions,
		// Only the tag row matters here: its link to the other phrase is not modelled.
		AddNewTagElsewhereA: {
			as: () => memberA,
			run: (db) => db(INSERT_TAG, [TAG, NAME, 'kok', A]),
		},
		RestoreAdmin: {
			as: () => admin,
			run: (db, st) =>
				db(`update phrase_tag set deleted = false where id = $1`, [
					st.goneA === 'yes' ? GONE.A : GONE.B,
				]),
		},
	},
	offSpec: {
		...kept,
		RemoveOwnA: {
			...RemoveOwnA,
			intent: "Only an admin removes a phrase's tag link.",
		},
		RemoveForA: {
			...RemoveForA,
			intent: "Only an admin removes a phrase's tag link.",
		},
		RestoreOwnA: {
			...RestoreOwnA,
			intent: "Only an admin restores a phrase's tag link.",
		},
	},
	tables: [
		{
			...links,
			// An insert may create a link that is already removed: that harms nobody.
			insert: {
				...links.insert!,
				row: { ...links.insert!.row, deleted: false },
			},
		},
		...others,
	],
	probes: rules,
} satisfies Adapter
