import type { Actor, Adapter, Probe } from 'state-atlas'
import current, { tables, upvoteRaces } from '../requests/adapter.ts'
import {
	RULES,
	archivePhrases,
	futureStamp,
	rewriteKeys,
} from '../cross-table-rules.ts'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const REQ = 'a71a5000-0000-4000-8000-000000000001'
const COM = 'a71a5000-0000-4000-8000-000000000002'
const LINK = 'a71a5000-0000-4000-8000-000000000003'
const PHRASE = 'a417afc8-6c80-4589-a314-55ac756b28f1'
const PHRASE2 = 'd9da12a0-18f3-4836-af4b-8ea9423848ca'
const memberA: Actor = { name: 'A', sub: A }
const memberB: Actor = { name: 'B', sub: B }

const live = (over: Record<string, string> = {}) => ({
	req: 'live',
	upA: 'on',
	upB: 'none',
	count: 'right',
	com: 'none',
	link: 'none',
	kindB: 'member',
	...over,
})

const LINK_INSERT = `insert into comment_phrase_link (comment_id, request_id, phrase_id) values ($1, $2, $3) returning id`
const AHEAD = `now() + interval '100 years'`

const VOTE = `insert into phrase_request_upvote (request_id, uid) values ($1, $2)`
const UNVOTE = `delete from phrase_request_upvote where request_id = $1`

// There is no removed link or upvote to restore, and deleting one is how it is removed.
const {
	RestoreLinkB: _restore,
	EraseLinkB: _eraseLink,
	EraseUpvoteB: _eraseUpvote,
	DetachByA: _detach,
	UnvoteForA: _unvote,
	// The app offers no restore; whether the database also refuses one is not a rule here.
	RestoreRequestA: _restoreParent,
	...offSpec
} = current.offSpec!
const [requestTable, , commentTable] = tables({ deleted: false })
const [, upvoteTable, , linkTable] = tables()
const asB = (st: Record<string, string>): Actor => ({
	name: 'B',
	sub: B,
	anonymous: st.kindB === 'guest',
})
const gone = (v: string) => (v === 'deleted' || v === 'off' ? 'none' : v)

const rules: Array<Probe> = [
	{
		name: 'Rewrite id or created_at',
		intent: RULES.keys,
		from: live({ com: 'live', link: 'live' }),
		consequence:
			'The owner of a row can rewrite when it was created, or give it a new id.',
		run: async (step, db) =>
			(await rewriteKeys(step, db, [
				{ table: 'phrase_request', actor: memberA, key: { id: REQ } },
				{
					table: 'phrase_request_upvote',
					actor: memberA,
					key: { request_id: REQ, uid: A },
				},
				{ table: 'request_comment', actor: memberB, key: { id: COM } },
				{ table: 'comment_phrase_link', actor: memberB, key: { id: LINK } },
			])) === 0,
	},
	{
		name: 'Stamp a new row in the future',
		intent: RULES.stamp,
		from: live({ com: 'live' }),
		consequence:
			'A row stamped in the future sorts first until that time comes.',
		async run(step, db) {
			let kept = 0
			for (const stamp of [
				() =>
					futureStamp(
						step,
						db,
						memberA,
						'phrase_request',
						`insert into phrase_request (prompt, lang, requester_uid, created_at) values ('Later?', 'kok', $1, ${AHEAD}) returning id`,
						[A]
					),
				() =>
					futureStamp(
						step,
						db,
						memberB,
						'phrase_request_upvote',
						`insert into phrase_request_upvote (request_id, uid, created_at) values ($1, $2, ${AHEAD}) returning request_id, uid`,
						[REQ, B]
					),
				() =>
					futureStamp(
						step,
						db,
						memberB,
						'request_comment',
						`insert into request_comment (request_id, content, created_at) values ($1, 'Later.', ${AHEAD}) returning id`,
						[REQ]
					),
				() =>
					futureStamp(
						step,
						db,
						memberB,
						'comment_phrase_link',
						`insert into comment_phrase_link (comment_id, request_id, phrase_id, created_at) values ($1, $2, $3, ${AHEAD}) returning id`,
						[COM, REQ, PHRASE2]
					),
			])
				if (await stamp()) kept++
			return kept === 0
		},
	},
	{
		name: 'Point a comment at an archived phrase',
		intent: RULES.archived,
		from: live({ com: 'live' }),
		consequence: 'A comment shows a phrase that an admin archived.',
		run: async (step, db) => {
			await archivePhrases(db, [PHRASE, PHRASE2], true)
			let made = 0
			const linked = await step(
				memberB,
				'links an archived phrase to their comment',
				LINK_INSERT,
				[COM, REQ, PHRASE2]
			)
			if (linked.ok) {
				made++
				await db.query(`delete from comment_phrase_link where id = $1`, [
					linked.returned!.id,
				])
			}
			const posted = await step(
				memberB,
				'posts a new comment with an archived phrase',
				`select (create_comment_with_phrases($1, 'Like this.', null, array[$2]::uuid[]))->'request_comment'->>'id' as id`,
				[REQ, PHRASE2]
			)
			if (posted.ok) {
				made++
				await db.query(`delete from request_comment where id = $1`, [
					posted.returned!.id,
				])
			}
			await archivePhrases(db, [PHRASE, PHRASE2], false)
			return made === 0
		},
	},
	{
		name: 'Link the same phrase twice',
		intent: 'No two links join the same comment and phrase.',
		from: live({ com: 'live', link: 'live' }),
		consequence: 'The comment lists the phrase twice.',
		run: async (step, db) => {
			const o = await step(
				memberB,
				'links the same phrase to their comment a second time',
				LINK_INSERT,
				[COM, REQ, PHRASE]
			)
			if (o.ok)
				await db.query(
					`delete from comment_phrase_link where comment_id = $1 and id <> $2`,
					[COM, LINK]
				)
			return !o.ok
		},
	},
]

export default {
	...current,
	// A link or upvote the database has marked deleted reads as absent, as the app shows it.
	async read(db, before) {
		const st = await current.read(db, before)
		return {
			...st,
			upA: gone(st.upA),
			upB: gone(st.upB),
			link: gone(st.link),
		}
	},
	actions: {
		...current.actions,
		UpvoteA: { as: () => memberA, run: (db) => db(VOTE, [REQ, A]) },
		UpvoteB: { as: asB, run: (db) => db(VOTE, [REQ, B]) },
		UnvoteA: { as: () => memberA, run: (db) => db(UNVOTE, [REQ]) },
		UnvoteB: { as: asB, run: (db) => db(UNVOTE, [REQ]) },
		DetachB: {
			as: asB,
			run: (db) =>
				db(
					`delete from comment_phrase_link where comment_id = $1 and phrase_id = $2`,
					[COM, PHRASE]
				),
		},
	},
	offSpec: {
		...offSpec,
		// Today's detach: mark the link deleted.
		FlagLinkB: {
			intent: 'Nobody updates a link: removing one deletes it.',
			as: () => memberB,
			run: (db) =>
				db(`update comment_phrase_link set deleted = true where id = $1`, [
					LINK,
				]),
		},
		// Today's unvote: mark the upvote deleted.
		FlagUpvoteB: {
			intent: 'Nobody updates an upvote: taking one back deletes it.',
			as: () => memberB,
			run: (db) =>
				db(
					`update phrase_request_upvote set deleted = true where request_id = $1 and uid = $2`,
					[REQ, B]
				),
		},
		UnvoteForA: {
			intent: "Nobody can change another person's vote.",
			as: () => memberB,
			run: (db) =>
				db(
					`delete from phrase_request_upvote where request_id = $1 and uid = $2`,
					[REQ, A]
				),
		},
		DetachByA: {
			intent: "Only a comment's author can change its phrases.",
			as: () => memberA,
			run: (db) => db(`delete from comment_phrase_link where id = $1`, [LINK]),
		},
	},
	tables: [
		// An insert may create a row that is already removed, so `deleted` counts as a column the app sends.
		requestTable,
		commentTable,
		{
			...upvoteTable,
			insert: { ...upvoteTable.insert!, row: { request_id: REQ, uid: B } },
			// Taking an upvote back deletes it, and the app never updates one.
			deletes: true,
			update: { ...upvoteTable.update!, declared: [] },
		},
		{
			...linkTable,
			// Removing a link deletes it, and the app never updates one.
			deletes: true,
			update: { ...linkTable.update!, declared: [] },
		},
	],
	races: upvoteRaces(VOTE, UNVOTE),
	probes: [...current.probes!, ...rules],
} satisfies Adapter
