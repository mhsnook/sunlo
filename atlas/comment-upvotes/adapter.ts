import type { Adapter, Actor, State } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const LANG = 'kok'
const REQ = 'a71a5000-0000-4000-8000-000000000920'
// B's other comment, which a reply hangs under.
const PARENT = 'a71a5000-0000-4000-8000-000000000921'
const COM = 'a71a5000-0000-4000-8000-000000000922'

const memberB: Actor = { name: 'B', sub: B }
const asA = (st: State): Actor => ({
	name: 'A',
	sub: A,
	anonymous: st.kindA === 'guest',
})
const asB = () => memberB

const at = (over: State = {}): State => ({
	req: 'live',
	com: 'top',
	upA: 'none',
	upB: 'on',
	count: 'right',
	kindA: 'member',
	...over,
})

// B's comment on the request: the staged one, or the one the RPC made.
const COMMENT = `(select id from request_comment where request_id = '${REQ}' and uid = '${B}' and id <> '${PARENT}')`
// The thumb with no row loaded: an upsert of the whole row.
const UPSERT = `insert into comment_upvote (comment_id, uid, deleted) values (${COMMENT}, $1, false)
	on conflict (comment_id, uid) do update set comment_id = excluded.comment_id, uid = excluded.uid, deleted = excluded.deleted`
// The thumb with a row loaded: flip deleted, filtered by comment only.
const FLIP = `update comment_upvote set deleted = $1 where comment_id in ${COMMENT}`
const COMMENT_RPC = `select create_comment_with_phrases($1, 'State atlas comment', $2, '{}')`

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	async stage(db, st) {
		await db.withoutTriggers(async () => {
			await db.query(
				`insert into phrase_request (id, requester_uid, lang, prompt, deleted) values ($1, $2, $3, 'State atlas request', $4)`,
				[REQ, B, LANG, st.req === 'deleted']
			)
			await db.query(
				`insert into request_comment (id, request_id, uid, content) values ($1, $2, $3, 'State atlas parent comment')`,
				[PARENT, REQ, B]
			)
			if (st.com === 'none') return
			const gone = st.com.endsWith('Gone')
			const votes = [st.upA, st.upB].filter((v) => v === 'on').length
			await db.query(
				`insert into request_comment (id, request_id, parent_comment_id, uid, content, deleted, upvote_count) values ($1, $2, $3, $4, $5, $6, $7)`,
				[
					COM,
					REQ,
					st.com.startsWith('reply') ? PARENT : null,
					B,
					gone ? '' : 'State atlas comment',
					gone,
					votes + (st.count === 'wrong' ? 5 : 0),
				]
			)
			for (const [uid, vote] of [
				[A, st.upA],
				[B, st.upB],
			])
				if (vote !== 'none')
					await db.query(
						`insert into comment_upvote (comment_id, uid, deleted) values ($1, $2, $3)`,
						[COM, uid, vote === 'off']
					)
		})
	},

	async read(db, before) {
		const req = (
			await db.query(`select deleted from phrase_request where id = $1`, [REQ])
		).rows[0]
		const comments = (
			await db.query(
				`select id, parent_comment_id, deleted, upvote_count from request_comment where request_id = $1 and id <> $2`,
				[REQ, PARENT]
			)
		).rows
		if (comments.length > 1)
			throw new Error('the model follows one comment of B, and there are more')
		const c = comments[0]
		if (!c)
			return {
				...before,
				req: req.deleted ? 'deleted' : 'live',
				com: 'none',
				upA: 'none',
				upB: 'none',
				count: 'right',
			}
		const votes = (
			await db.query(
				`select uid, deleted from comment_upvote where comment_id = $1`,
				[c.id]
			)
		).rows
		if (votes.some((v) => v.uid !== A && v.uid !== B))
			throw new Error('an upvote by someone the model does not follow')
		const vote = (uid: string) => {
			const v = votes.find((x) => x.uid === uid)
			return v ? (v.deleted ? 'off' : 'on') : 'none'
		}
		const place = c.parent_comment_id ? 'reply' : 'top'
		return {
			...before,
			req: req.deleted ? 'deleted' : 'live',
			com: c.deleted ? `${place}Gone` : place,
			upA: vote(A),
			upB: vote(B),
			count:
				c.upvote_count === votes.filter((v) => !v.deleted).length
					? 'right'
					: 'wrong',
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		DeleteRequestB: {
			as: asB,
			run: (db) =>
				db(`update phrase_request set deleted = true where id in ($1)`, [REQ]),
		},
		// B may comment again; the model follows one comment.
		CommentB: {
			as: asB,
			scope: (st) => st.com === 'none',
			run: (db) => db(COMMENT_RPC, [REQ, null]),
		},
		ReplyB: {
			as: asB,
			scope: (st) => st.com === 'none',
			run: (db) => db(COMMENT_RPC, [REQ, PARENT]),
		},
		RemoveCommentB: {
			as: asB,
			run: (db) =>
				db(`update request_comment set deleted = true where id = ${COMMENT}`),
		},
		UpvoteA: { as: asA, run: (db) => db(UPSERT, [A]) },
		UnvoteA: { as: asA, run: (db) => db(FLIP, [true]) },
		RevoteA: { as: asA, run: (db) => db(FLIP, [false]) },
		UnvoteB: { as: asB, run: (db) => db(FLIP, [true]) },
		RevoteB: { as: asB, run: (db) => db(FLIP, [false]) },
	},

	offSpec: {
		EraseVoteA: {
			intent:
				'Nothing is hard-deleted (section 9; docs/database.md). The delete policy on comment_upvote remains (section 20 lists the three upvote tables).',
			as: asA,
			run: (db) =>
				db(`delete from comment_upvote where comment_id in ${COMMENT}`),
		},
		SetCountB: {
			intent:
				'upvote_count stays in step (checked Ideal item, section 9). The owner update policy on request_comment pins no columns (sections 8 and 20).',
			as: asB,
			run: (db) =>
				db(
					`update request_comment set upvote_count = upvote_count + 5 where id = ${COMMENT}`
				),
		},
		VoteForB: {
			intent: "Nobody upvotes in another person's name.",
			as: asA,
			run: (db) =>
				db(
					`insert into comment_upvote (comment_id, uid) values (${COMMENT}, $1)`,
					[B]
				),
		},
		FlipForA: {
			intent: "Nobody changes another person's upvote.",
			as: asB,
			run: (db) =>
				db(`update comment_upvote set deleted = not deleted where uid = $1`, [
					A,
				]),
		},
		MoveVoteA: {
			intent:
				'An upvote update changes only deleted (checked Ideal item, section 9: guard_soft_delete_only).',
			as: asA,
			run: (db) =>
				db(`update comment_upvote set comment_id = $1 where uid = $2`, [
					PARENT,
					A,
				]),
		},
	},

	tables: [
		{
			table: 'comment_upvote',
			actor: { name: 'A', sub: A },
			insert: {
				from: at(),
				row: { comment_id: COM, uid: A, deleted: false },
			},
			update: {
				from: at({ upA: 'on' }),
				where: { comment_id: COM, uid: A },
				declared: ['deleted'],
			},
		},
	],

	probes: [
		{
			name: 'Upvote a comment on a removed request',
			intent:
				'A deleted parent should block child writes: section 20 lists deleted requests and comments still accepting children, and section 8 says a deleted request takes no new comments or upvotes.',
			from: at({ req: 'deleted' }),
			consequence:
				'A upvoted a comment on a request its owner removed; the comment count rose.',
			async run(step) {
				const out = await step(
					{ name: 'A', sub: A },
					'upvotes B’s comment on the removed request',
					UPSERT,
					[A]
				)
				return !(out.ok && out.rows > 0)
			},
		},
	],
} satisfies Adapter
