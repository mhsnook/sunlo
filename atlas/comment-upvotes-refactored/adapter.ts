import type { Adapter } from 'state-atlas'
import current from '../comment-upvotes/adapter.ts'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const COM = 'a71a5000-0000-4000-8000-000000000922'
const memberA = { name: 'A', sub: A }
const memberB = { name: 'B', sub: B }

const at = (over = {}) => ({
	req: 'live',
	com: 'top',
	upA: 'none',
	upB: 'on',
	count: 'right',
	kindA: 'member',
	...over,
})

// The same database and the same statements as the current design. The
// upvote on a removed request is an action here that the spec refuses, so
// its probe is dropped.
export default {
	...current,
	offSpec: {
		...current.offSpec,
		SetCountB: {
			...current.offSpec.SetCountB,
			intent:
				'upvote_count stays in step (section 9). An owner update changes only the columns it means to (section 8).',
		},
		RestoreCommentB: {
			intent: 'A removed comment stays removed (answer 17).',
			as: () => memberB,
			run: (db) =>
				db(`update request_comment set deleted = false where id = $1`, [COM]),
		},
	},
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
