// Probe 3b: both requests insert before either commits (READ COMMITTED, as PostgREST runs).
import { sql } from './db.mjs'
import { randomUUID } from 'node:crypto'
const insertAs = async (tx, by, forUid, type) => {
	const [l, m] = [by, forUid].toSorted()
	await tx`select set_config('request.jwt.claim.sub', ${by}, true)`
	await tx`set local role authenticated`
	return (
		await tx`insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type) values (${by}, ${forUid}, ${l}, ${m}, ${type}) returning action_type`
	)[0].action_type
}
async function overlap(setup, x, y) {
	const [a, b] = [randomUUID(), randomUUID()].toSorted()
	await sql`insert into user_profile (uid) values (${a}), (${b})`
	const who = { a, b }
	for (const [p, q, t] of setup)
		await sql.begin((tx) => insertAs(tx, who[p], who[q], t))
	let inserted1, inserted2
	const p1 = new Promise((r) => (inserted1 = r)),
		p2 = new Promise((r) => (inserted2 = r))
	const res = {}
	const t1 = sql
		.begin(async (tx) => {
			res[x.join(' ')] = await insertAs(tx, who[x[0]], who[x[1]], x[2])
			inserted1()
			await p2
		})
		.catch((e) => {
			res[x.join(' ')] = 'REJECTED ' + e.message
			inserted1()
		})
	const t2 = sql
		.begin(async (tx) => {
			await p1
			res[y.join(' ')] = await insertAs(tx, who[y[0]], who[y[1]], y[2])
			inserted2()
		})
		.catch((e) => {
			res[y.join(' ')] = 'REJECTED ' + e.message
			inserted2()
		})
	await Promise.all([t1, t2])
	const status = (
		await sql`select status from friend_summary where uid_less=${a} and uid_more=${b}`
	)[0]?.status
	const log = (
		await sql`select action_type, uid_by=${a} as by_a from friend_request_action where uid_less=${a} and uid_more=${b} order by created_at`
	).map((r) => (r.by_a ? 'a:' : 'b:') + r.action_type)
	await sql`delete from user_profile where uid in (${a}, ${b})`
	return { res, status, log }
}
console.log(
	'pending(a invited): b accept || a cancel   ',
	JSON.stringify(
		await overlap(
			[['a', 'b', 'invite']],
			['b', 'a', 'accept'],
			['a', 'b', 'cancel']
		)
	)
)
console.log(
	'pending(a invited): a cancel || b accept   ',
	JSON.stringify(
		await overlap(
			[['a', 'b', 'invite']],
			['a', 'b', 'cancel'],
			['b', 'a', 'accept']
		)
	)
)
console.log(
	'unconnected: a invite || b invite          ',
	JSON.stringify(await overlap([], ['a', 'b', 'invite'], ['b', 'a', 'invite']))
)
console.log(
	'unconnected: a invite || a invite (2 tabs)  ',
	JSON.stringify(await overlap([], ['a', 'b', 'invite'], ['a', 'b', 'invite']))
)
await sql.end()
