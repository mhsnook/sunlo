import type { Actor, Adapter, State } from 'state-atlas'
import current from '../comment-upvotes/adapter.ts'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const REQ = 'a71a5000-0000-4000-8000-000000000920'
const PARENT = 'a71a5000-0000-4000-8000-000000000921'
const COM = 'a71a5000-0000-4000-8000-000000000922'
const memberA: Actor = { name: 'A', sub: A }
const memberB: Actor = { name: 'B', sub: B }
const asA = (st: State): Actor => ({
	name: 'A',
	sub: A,
	anonymous: st.kindA === 'guest',
})

const at = (over: State = {}): State => ({
	req: 'live',
	com: 'live',
	upA: 'none',
	count: 'right',
	kindA: 'member',
	...over,
})

// The current adapter's states: a top-level comment, and no upvote by B.
const today = (st: State): State => ({
	...st,
	com: st.com === 'live' ? 'top' : st.com === 'removed' ? 'topGone' : 'none',
	upB: 'none',
})

// B's comment on the request: the staged one, or the one the RPC made.
const COMMENT = `(select id from request_comment where request_id = '${REQ}' and uid = '${B}' and id <> '${PARENT}')`
const VOTE = `insert into comment_upvote (comment_id, uid) values (${COMMENT}, $1)`
const UNVOTE = `delete from comment_upvote where comment_id in ${COMMENT} and uid = $1`

const { DeleteRequestB, CommentB, RemoveCommentB } = current.actions
const { SetCountB, VoteForB, FlipForA, MoveVoteA } = current.offSpec!
const [votes] = current.tables!

export default {
	...current,
	// The current adapter stages the count from the rows; the author's
	// implicit upvote adds one.
	async stage(db, st) {
		await current.stage(db, today(st))
		if (st.com !== 'none')
			await db.withoutTriggers(() =>
				db.query(
					`update request_comment set upvote_count = upvote_count + 1 where id = $1`,
					[COM]
				)
			)
	},
	// A row marked deleted reads as absent, as the app shows it. The count is
	// right when it is the other people's upvotes plus one for the author.
	async read(db, before) {
		const req = (
			await db.query(`select deleted from phrase_request where id = $1`, [REQ])
		).rows[0]
		const c = (
			await db.query(
				`select id, deleted, upvote_count from request_comment where request_id = $1 and id <> $2`,
				[REQ, PARENT]
			)
		).rows[0]
		if (!c)
			return {
				...before,
				req: req.deleted ? 'deleted' : 'live',
				com: 'none',
				upA: 'none',
				count: 'right',
			}
		const rows = (
			await db.query(
				`select uid from comment_upvote where comment_id = $1 and not deleted`,
				[c.id]
			)
		).rows as Array<{ uid: string }>
		return {
			...before,
			req: req.deleted ? 'deleted' : 'live',
			com: c.deleted ? 'removed' : 'live',
			upA: rows.some((r) => r.uid === A) ? 'on' : 'none',
			count:
				c.upvote_count === rows.filter((r) => r.uid !== B).length + 1
					? 'right'
					: 'wrong',
		}
	},
	actions: {
		DeleteRequestB,
		CommentB,
		RemoveCommentB,
		UpvoteA: { as: asA, run: (db) => db(VOTE, [A]) },
		UnvoteA: { as: asA, run: (db) => db(UNVOTE, [A]) },
	},
	offSpec: {
		SetCountB,
		RestoreCommentB: {
			intent: 'A removed comment stays removed (answer 17).',
			as: () => memberB,
			run: (db) =>
				db(`update request_comment set deleted = false where id = $1`, [COM]),
		},
		VoteOwnB: {
			intent:
				'The author’s upvote is implicit: nobody upvotes their own comment.',
			as: () => memberB,
			run: (db) => db(VOTE, [B]),
		},
		// Today's unvote: mark the row deleted.
		FlagVoteA: {
			intent: 'Nobody updates an upvote: unvoting deletes it.',
			as: () => memberA,
			run: (db) =>
				db(
					`update comment_upvote set deleted = true where comment_id in ${COMMENT} and uid = $1`,
					[A]
				),
		},
		VoteForB,
		FlipForA,
		EraseForA: {
			intent: "Nobody removes another person's upvote.",
			as: () => memberB,
			run: (db) => db(UNVOTE, [A]),
		},
		MoveVoteA: {
			...MoveVoteA,
			intent: 'Nobody updates an upvote: unvoting deletes it.',
		},
	},
	tables: [
		{
			...votes,
			insert: { from: at(), row: { comment_id: COM, uid: A } },
			// The app never updates an upvote.
			update: {
				from: at({ upA: 'on' }),
				where: { comment_id: COM, uid: A },
				declared: [],
			},
			// Unvoting deletes the row.
			deletes: true,
		},
	],
	probes: [
		{
			name: 'An upvote stamped in the future',
			intent: 'created_at is never later than server time (answer 29).',
			from: at(),
			consequence:
				'The upvote sorts as the newest on the comment for a day, ahead of every upvote written after it.',
			async run(step, admin) {
				const out = await step(
					memberA,
					'upvotes B’s comment, stamped a day ahead of the server',
					`insert into comment_upvote (comment_id, uid, created_at) values ($1, $2, now() + interval '1 day')`,
					[COM, A]
				)
				const row = (
					await admin.query(
						`select created_at > now() as ahead from comment_upvote where comment_id = $1 and uid = $2`,
						[COM, A]
					)
				).rows[0]
				return !(out.ok && row?.ahead)
			},
		},
		{
			name: 'Change the time of an upvote',
			intent: 'No update changes id or created_at (answer 13).',
			from: at({ upA: 'on' }),
			consequence: 'The upvote’s time is no longer when it was made.',
			async run(step) {
				const out = await step(
					memberA,
					'moves the time of A’s upvote back a year',
					`update comment_upvote set created_at = created_at - interval '1 year' where comment_id = $1 and uid = $2`,
					[COM, A]
				)
				return !(out.ok && out.rows > 0)
			},
		},
	],
} satisfies Adapter
