import type {
	Actor,
	ActorDb,
	Adapter,
	AdminDb,
	Probe,
	State,
} from 'state-atlas'
import { RULES, futureStamp, rewriteKeys } from '../cross-table-rules.ts'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const ADMIN = 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0'
// A's row, the child B adds under it, and the parent some rows need, in
// whichever table the state names.
const ROW = 'a71a5000-0000-4000-8000-000000000960'
const CHILD = 'a71a5000-0000-4000-8000-000000000961'
const PARENT = 'a71a5000-0000-4000-8000-000000000962'
// A seeded phrase, for the phrase B puts on A's playlist.
const PHRASE = 'd9da12a0-18f3-4836-af4b-8ea9423848ca'
const LANG = 'kok'

const memberA: Actor = { name: 'A', sub: A }
const memberB: Actor = { name: 'B', sub: B }
const admin: Actor = { name: 'admin', sub: ADMIN }
const guest: Actor = { name: 'guest', sub: B, anonymous: true }

type Kind = {
	table: string
	// The column that marks a row removed.
	flag: 'deleted' | 'archived'
	// What A's client sends to create the row.
	create: string
	stageParent?: (db: AdminDb) => Promise<unknown>
	stageRow: (db: AdminDb, removed: boolean) => Promise<unknown>
	child?: {
		table: string
		// What B's client sends to add a row under A's.
		add: string
		stage: (db: AdminDb) => Promise<unknown>
	}
}

const stageRequestBy = (
	db: AdminDb,
	id: string,
	uid: string,
	removed: boolean
) =>
	db.query(
		`insert into phrase_request (id, requester_uid, lang, prompt, deleted) values ($1, $2, $3, 'State atlas request', $4)`,
		[id, uid, LANG, removed]
	)
const stagePhraseBy = (
	db: AdminDb,
	id: string,
	uid: string,
	removed: boolean
) =>
	db.query(
		`insert into phrase (id, lang, text, added_by, archived) values ($1, $2, $3, $4, $5)`,
		[id, LANG, `State atlas phrase ${id.slice(-3)}`, uid, removed]
	)

const KINDS: Record<string, Kind> = {
	request: {
		table: 'phrase_request',
		flag: 'deleted',
		create: `insert into phrase_request (id, requester_uid, lang, prompt) values ('${ROW}', '${A}', '${LANG}', 'State atlas request')`,
		stageRow: (db, removed) => stageRequestBy(db, ROW, A, removed),
		child: {
			table: 'request_comment',
			add: `insert into request_comment (id, request_id, content) values ('${CHILD}', '${ROW}', 'State atlas comment')`,
			stage: (db) =>
				db.query(
					`insert into request_comment (id, request_id, uid, content) values ($1, $2, $3, 'State atlas comment')`,
					[CHILD, ROW, B]
				),
		},
	},
	playlist: {
		table: 'phrase_playlist',
		flag: 'deleted',
		create: `insert into phrase_playlist (id, uid, title, lang) values ('${ROW}', '${A}', 'State atlas public playlist', '${LANG}')`,
		stageRow: (db, removed) =>
			db.query(
				`insert into phrase_playlist (id, uid, title, lang, deleted) values ($1, $2, 'State atlas public playlist', $3, $4)`,
				[ROW, A, LANG, removed]
			),
		child: {
			table: 'playlist_phrase_link',
			add: `insert into playlist_phrase_link (id, playlist_id, phrase_id, "order") values ('${CHILD}', '${ROW}', '${PHRASE}', 1)`,
			stage: (db) =>
				db.query(
					`insert into playlist_phrase_link (id, uid, playlist_id, phrase_id, "order") values ($1, $2, $3, $4, 1)`,
					[CHILD, B, ROW, PHRASE]
				),
		},
	},
	comment: {
		table: 'request_comment',
		flag: 'deleted',
		create: `insert into request_comment (id, request_id, content) values ('${ROW}', '${PARENT}', 'State atlas comment')`,
		stageParent: (db) => stageRequestBy(db, PARENT, B, false),
		stageRow: (db, removed) =>
			db.query(
				`insert into request_comment (id, request_id, uid, content, deleted) values ($1, $2, $3, $4, $5)`,
				[ROW, PARENT, A, removed ? '' : 'State atlas comment', removed]
			),
		child: {
			table: 'request_comment',
			add: `insert into request_comment (id, request_id, parent_comment_id, content) values ('${CHILD}', '${PARENT}', '${ROW}', 'State atlas reply')`,
			stage: (db) =>
				db.query(
					`insert into request_comment (id, request_id, parent_comment_id, uid, content) values ($1, $2, $3, $4, 'State atlas reply')`,
					[CHILD, PARENT, ROW, B]
				),
		},
	},
	phrase: {
		table: 'phrase',
		flag: 'archived',
		create: `insert into phrase (id, lang, text, added_by) values ('${ROW}', '${LANG}', 'State atlas phrase 960', '${A}')`,
		stageRow: (db, removed) => stagePhraseBy(db, ROW, A, removed),
		child: {
			table: 'phrase_translation',
			add: `insert into phrase_translation (id, phrase_id, lang, text, added_by) values ('${CHILD}', '${ROW}', 'eng', 'State atlas translation by B', '${B}')`,
			stage: (db) =>
				db.query(
					`insert into phrase_translation (id, phrase_id, lang, text, added_by) values ($1, $2, 'eng', 'State atlas translation by B', $3)`,
					[CHILD, ROW, B]
				),
		},
	},
	translation: {
		table: 'phrase_translation',
		flag: 'archived',
		create: `insert into phrase_translation (id, phrase_id, lang, text, added_by) values ('${ROW}', '${PARENT}', 'eng', 'State atlas translation by A', '${A}')`,
		stageParent: (db) => stagePhraseBy(db, PARENT, B, false),
		stageRow: (db, removed) =>
			db.query(
				`insert into phrase_translation (id, phrase_id, lang, text, added_by, archived) values ($1, $2, 'eng', 'State atlas translation by A', $3, $4)`,
				[ROW, PARENT, A, removed]
			),
	},
}

const kindOf = (st: State) => KINDS[st.table]
const at = (table: string, over: State = {}): State => ({
	table,
	row: 'live',
	child: 'none',
	...over,
})

async function stageKind(db: AdminDb, st: State) {
	const kind = kindOf(st)
	if (!kind) return
	await db.withoutTriggers(async () => {
		await kind.stageParent?.(db)
		if (st.row === 'none') return
		await kind.stageRow(db, st.row === 'removed')
		if (st.child === 'live') await kind.child?.stage(db)
	})
}

const setFlag = (removed: boolean) => (db: ActorDb, st: State) =>
	db(
		`update ${kindOf(st).table} set ${kindOf(st).flag} = ${removed} where id = $1`,
		[ROW]
	)

const onTable = (st: State) => st.table !== 'none'

// A second row of each table by A, inserted and deleted again inside a probe.
const FRESH = 'a71a5000-0000-4000-8000-000000000963'
const AHEAD = `now() + interval '100 years'`

const probes: Array<Probe> = [
	{
		name: 'Rewrite id or created_at',
		intent: RULES.keys,
		from: at('request'),
		consequence:
			'The owner of a row can rewrite when it was created, or give it a new id.',
		async run(step, db) {
			for (const table of ['playlist', 'comment', 'phrase', 'translation'])
				await stageKind(db, at(table))
			return (
				(await rewriteKeys(
					step,
					db,
					Object.values(KINDS).map((k) => ({
						table: k.table,
						actor: memberA,
						key: { id: ROW },
					}))
				)) === 0
			)
		},
	},
	{
		name: 'Stamp a new row in the future',
		intent: RULES.stamp,
		from: at('comment', { row: 'none' }),
		consequence:
			'A row stamped in the future sorts first until that time comes.',
		async run(step, db) {
			await stageKind(db, at('translation', { row: 'none' }))
			let kept = 0
			for (const [table, sql] of [
				[
					'phrase_request',
					`insert into phrase_request (id, requester_uid, lang, prompt, created_at) values ('${FRESH}', '${A}', '${LANG}', 'Later?', ${AHEAD}) returning id`,
				],
				[
					'phrase_playlist',
					`insert into phrase_playlist (id, uid, title, lang, created_at) values ('${FRESH}', '${A}', 'Later', '${LANG}', ${AHEAD}) returning id`,
				],
				[
					'request_comment',
					`insert into request_comment (id, request_id, content, created_at) values ('${FRESH}', '${PARENT}', 'Later.', ${AHEAD}) returning id`,
				],
				[
					'phrase',
					`insert into phrase (id, lang, text, added_by, created_at) values ('${FRESH}', '${LANG}', 'State atlas later', '${A}', ${AHEAD}) returning id`,
				],
				[
					'phrase_translation',
					`insert into phrase_translation (id, phrase_id, lang, text, added_by, created_at) values ('${FRESH}', '${PARENT}', 'eng', 'Later', '${A}', ${AHEAD}) returning id`,
				],
			])
				if (await futureStamp(step, db, memberA, table, sql, [])) kept++
			return kept === 0
		},
	},
	{
		name: 'Point a new row at a removed phrase',
		intent: RULES.archived,
		from: at('phrase', { row: 'removed' }),
		consequence:
			'A playlist, a comment, a tag or a deck shows a phrase that was removed.',
		async run(step, db) {
			// Rows of B's that a new reference can hang under.
			await db.withoutTriggers(async () => {
				await stageRequestBy(db, PARENT, B, false)
				await db.query(
					`insert into request_comment (id, request_id, uid, content) values ($1, $2, $3, 'State atlas comment')`,
					[CHILD, PARENT, B]
				)
				await db.query(
					`insert into phrase_playlist (id, uid, title, lang) values ($1, $2, 'State atlas playlist of B', $3)`,
					[PARENT, B, LANG]
				)
				await db.query(
					`insert into tag (id, name, lang, added_by) values ($1, 'state atlas', $2, $3)`,
					[PARENT, LANG, B]
				)
				await db.query(
					`insert into user_deck (uid, lang) values ($1, $2) on conflict do nothing`,
					[B, LANG]
				)
			})
			let made = 0
			for (const [what, sql] of [
				[
					'puts the removed phrase on their playlist',
					`insert into playlist_phrase_link (playlist_id, phrase_id, "order") values ('${PARENT}', '${ROW}', 1)`,
				],
				[
					'links the removed phrase to their comment',
					`insert into comment_phrase_link (comment_id, request_id, phrase_id) values ('${CHILD}', '${PARENT}', '${ROW}')`,
				],
				[
					'tags the removed phrase',
					`insert into phrase_tag (phrase_id, tag_id) values ('${ROW}', '${PARENT}')`,
				],
				[
					'adds a card for the removed phrase',
					`insert into user_card (phrase_id, lang, direction) values ('${ROW}', '${LANG}', 'forward')`,
				],
				[
					'translates the removed phrase',
					`insert into phrase_translation (phrase_id, lang, text) values ('${ROW}', 'eng', 'State atlas late translation')`,
				],
			])
				if ((await step(memberB, what, sql)).ok) made++
			return made === 0
		},
	},
	{
		name: 'Add a removed translation again',
		intent:
			'A removed translation does not stop anyone adding the same text again.',
		from: at('translation', { row: 'removed' }),
		consequence:
			'Nobody can add the text again, and its owner cannot restore it, so it is gone for good.',
		run: async (step) =>
			(
				await step(
					memberA,
					'adds the text of their removed translation again',
					`insert into phrase_translation (phrase_id, lang, text) values ('${PARENT}', 'eng', 'State atlas translation by A')`
				)
			).ok,
	},
	{
		name: 'Confirm a removed draft',
		intent: 'A removed phrase takes nothing new, a confirmation included.',
		from: at('phrase', { row: 'removed' }),
		consequence: 'A removed draft is confirmed.',
		async run(step, db) {
			await db.withoutTriggers(async () => {
				await db.query(`update phrase set draft = true where id = $1`, [ROW])
				await db.query(
					`update user_profile set languages_known = $2::jsonb where uid = $1`,
					[B, JSON.stringify([{ lang: LANG, level: 'fluent' }])]
				)
			})
			return !(
				await step(
					memberB,
					'confirms the removed draft',
					`select confirm_draft_phrase($1)`,
					[ROW]
				)
			).ok
		},
	},
	{
		name: "Change a playlist's language",
		intent: "A playlist's language is fixed when it is made.",
		from: at('playlist'),
		consequence:
			'The playlist moves to another language, and its phrases no longer match it.',
		async run(step) {
			const o = await step(
				memberA,
				'changes the language of their playlist',
				`update phrase_playlist set lang = 'mar' where id = $1`,
				[ROW]
			)
			return !(o.ok && o.rows > 0)
		},
	},
	{
		name: 'Restore a removed comment',
		intent: 'An admin who undoes a removal gets the row back as it was.',
		from: at('comment', { row: 'live' }),
		consequence:
			'The comment comes back blank. Removing it empties its text, so even with a way for an admin to undo the removal, the text is gone.',
		async run(step, db) {
			await step(
				memberA,
				'removes their comment',
				`update request_comment set deleted = true where id = $1`,
				[ROW]
			)
			// No policy lets an admin undo it today (RestoreAdmin shows that), so
			// the undo here runs as the table's owner, to see what it would bring back.
			await db.query(
				`update request_comment set deleted = false where id = $1`,
				[ROW]
			)
			const row = (
				await db.query(`select content from request_comment where id = $1`, [
					ROW,
				])
			).rows[0]
			return row?.content === 'State atlas comment'
		},
	},
]

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	stage: stageKind,

	async read(db, before) {
		const kind = kindOf(before)
		if (!kind) return before
		const row = (
			await db.query(
				`select ${kind.flag} as removed from ${kind.table} where id = $1`,
				[ROW]
			)
		).rows[0]
		const child = kind.child
			? (
					await db.query(`select 1 from ${kind.child.table} where id = $1`, [
						CHILD,
					])
				).rowCount
			: 0
		return {
			...before,
			row: !row ? 'none' : row.removed ? 'removed' : 'live',
			child: child ? 'live' : 'none',
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		CreateA: {
			as: () => memberA,
			scope: onTable,
			run: (db, st) => db(kindOf(st).create),
		},
		RemoveA: { as: () => memberA, scope: onTable, run: setFlag(true) },
		RemoveAdmin: { as: () => admin, scope: onTable, run: setFlag(true) },
		RestoreAdmin: { as: () => admin, scope: onTable, run: setFlag(false) },
		AddChildB: {
			as: () => memberB,
			scope: (st) => !!kindOf(st)?.child,
			run: (db, st) => db(kindOf(st).child!.add),
		},
	},

	offSpec: {
		RestoreA: {
			intent:
				"An owner does not restore their own removed row, so an admin's removal sticks.",
			as: () => memberA,
			scope: onTable,
			run: setFlag(false),
		},
		RemoveB: {
			intent: 'Only its owner or an admin removes a row.',
			as: () => memberB,
			scope: onTable,
			run: setFlag(true),
		},
		AddChildGuest: {
			intent: 'Guests cannot add public content.',
			as: () => guest,
			scope: (st) => !!kindOf(st)?.child,
			run: (db, st) => db(kindOf(st).child!.add),
		},
		EraseA: {
			intent: 'Public content is removed, never erased.',
			as: () => memberA,
			scope: onTable,
			run: (db, st) =>
				db(`delete from ${kindOf(st).table} where id = $1`, [ROW]),
		},
	},

	probes,
} satisfies Adapter
