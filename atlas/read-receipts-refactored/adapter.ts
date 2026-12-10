import type { Adapter } from 'state-atlas'
import current from '../read-receipts/adapter.ts'

// The same database and the same statements as the current design, with A
// inviting B and B accepting, as the friends machine sends them, so the two
// can become friends again.
const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const [LESS, MORE] = [A, B].toSorted()
const ANSWER = `insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type) values ($1, $2, $3, $4, $5)`

export default {
	...current,

	async stage(db, st) {
		await current.stage(db, {
			...st,
			fr: st.fr === 'pending' ? 'apart' : st.fr,
		})
		if (st.fr === 'pending')
			await db.withoutTriggers(() =>
				db.query(
					`insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type, created_at)
					values ($1, $2, $3, $4, 'invite', now() - interval '1 hour')`,
					[A, B, LESS, MORE]
				)
			)
	},

	async read(db, before) {
		const after = await current.read(db, before)
		if (after.fr === 'friends') return after
		const status = (
			await db.query(
				`select status from friend_summary where uid_less = $1 and uid_more = $2`,
				[LESS, MORE]
			)
		).rows[0]?.status
		return { ...after, fr: status === 'pending' ? 'pending' : 'apart' }
	},

	actions: {
		...current.actions,
		// From a waiting invite, A's button sends cancel, not remove.
		UnfriendA: {
			...current.actions.UnfriendA,
			scope: (st) => st.fr === 'friends',
		},
		InviteA: {
			as: () => ({ name: 'A', sub: A }),
			scope: (st) => st.fr === 'apart',
			run: (db) => db(ANSWER, [A, B, LESS, MORE, 'invite']),
		},
		AcceptB: {
			as: () => ({ name: 'B', sub: B }),
			scope: (st) => st.fr === 'pending',
			run: (db) => db(ANSWER, [B, A, LESS, MORE, 'accept']),
		},
	},
} satisfies Adapter
