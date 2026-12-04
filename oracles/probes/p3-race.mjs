// Probe 3: two requests in flight at once, each in its own transaction (as PostgREST runs them).
import { sql } from './db.mjs'
import { randomUUID } from 'node:crypto'
const users = async () => {
	const [a, b] = [randomUUID(), randomUUID()].toSorted()
	await sql`insert into user_profile (uid) values (${a}), (${b})`
	return [a, b]
}
const insertAs = (tx, by, forUid, type) => {
	const [l, m] = [by, forUid].toSorted()
	return tx`select set_config('request.jwt.claim.sub', ${by}, true)`
		.then(() => tx`set local role authenticated`)
		.then(
			() =>
				tx`insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type) values (${by}, ${forUid}, ${l}, ${m}, ${type}) returning action_type`
		)
		.then((r) => r[0].action_type)
}
const statusOf = async (a, b) =>
	(
		await sql`select status from friend_summary where uid_less=${a} and uid_more=${b}`
	)[0]?.status
/** Two transactions: t1 starts first, both insert before either commits. */
async function race(setup, first, second) {
	const [a, b] = await users()
	const who = { a, b }
	for (const [x, y, t] of setup)
		await sql.begin((tx) => insertAs(tx, who[x], who[y], t))
	let release
	const gate = new Promise((r) => (release = r))
	const results = {}
	const t1 = sql
		.begin(async (tx) => {
			await tx`select now()` // fixes t1's now() first
			await new Promise((r) => setTimeout(r, 20))
			results.first = await insertAs(tx, who[first[0]], who[first[1]], first[2])
			await gate // hold t1 open until t2 has inserted too
		})
		.catch((e) => (results.first = 'REJECTED ' + e.message))
	await new Promise((r) => setTimeout(r, 5))
	const t2 = sql
		.begin(async (tx) => {
			await tx`select now()`
			results.second = await insertAs(
				tx,
				who[second[0]],
				who[second[1]],
				second[2]
			)
		})
		.catch((e) => (results.second = 'REJECTED ' + e.message))
	await t2
	release()
	await t1
	const log =
		await sql`select action_type, uid_by = ${a} as by_a, created_at from friend_request_action where uid_less=${a} and uid_more=${b} order by created_at`
	const out = {
		results,
		finalStatus: await statusOf(a, b),
		log: log.map((r) => `${r.by_a ? 'a' : 'b'}:${r.action_type}`),
	}
	await sql`delete from user_profile where uid in (${a}, ${b})`
	return out
}
console.log(
	'3a pending(a invited); t1=b accepts (started first), t2=a cancels:',
	JSON.stringify(
		await race(
			[['a', 'b', 'invite']],
			['b', 'a', 'accept'],
			['a', 'b', 'cancel']
		)
	)
)
console.log(
	'3b pending(a invited); t1=a cancels (started first), t2=b accepts:',
	JSON.stringify(
		await race(
			[['a', 'b', 'invite']],
			['a', 'b', 'cancel'],
			['b', 'a', 'accept']
		)
	)
)
console.log(
	'3c unconnected; t1=a invites, t2=b invites (mutual):',
	JSON.stringify(await race([], ['a', 'b', 'invite'], ['b', 'a', 'invite']))
)
console.log(
	'3d friends; t1=a removes, t2=b removes:',
	JSON.stringify(
		await race(
			[
				['a', 'b', 'invite'],
				['b', 'a', 'accept'],
			],
			['a', 'b', 'remove'],
			['b', 'a', 'remove']
		)
	)
)
await sql.end()
