// Probe 1: from every reachable relationship state, try every actor x action at the real trigger + RLS.
import { sql, A, B, sandbox, act, status } from './db.mjs'
const setups = {
	unconnected: [],
	'pending(A invited)': [[A, B, 'invite']],
	'pending(B invited)': [[B, A, 'invite']],
	friends: [
		[A, B, 'invite'],
		[B, A, 'accept'],
	],
	'unconnected(after remove)': [
		[A, B, 'invite'],
		[B, A, 'accept'],
		[A, B, 'remove'],
	],
}
const actions = ['invite', 'accept', 'decline', 'cancel', 'remove']
for (const [name, steps] of Object.entries(setups)) {
	for (const [actorName, by, other] of [
		['A', A, B],
		['B', B, A],
	]) {
		for (const a of actions) {
			const r = await sandbox(async (tx) => {
				for (const [i, [x, y, t]] of steps.entries()) {
					// Setup rows are stamped 10s apart in the past, so each has its own created_at.
					const s = await act(tx, x, y, t, {
						secondsAgo: 10 * (steps.length - i),
					})
					if (!s.ok) throw new Error('setup failed ' + s.error)
				}
				const res = await act(tx, by, other, a)
				return { res, after: (await status(tx, A, B)).status }
			})
			console.log(
				`${name.padEnd(26)} ${actorName} ${a.padEnd(7)} -> ${r.res.ok ? 'stored ' + r.res.stored : 'REJECTED: ' + r.res.error} ; status=${r.after}`
			)
		}
	}
}
await sql.end()
