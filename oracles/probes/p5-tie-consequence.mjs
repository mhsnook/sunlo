// Probe 5: what each side can do after "invite + cancel" lands in one insert request (one statement, one now()).
import { sql } from './db.mjs'
import { randomUUID } from 'node:crypto'
const [a, b] = [randomUUID(), randomUUID()].toSorted()
await sql`insert into user_profile (uid) values (${a}), (${b})`
const req = (by, forUid, types) =>
	sql
		.begin(async (tx) => {
			await tx`select set_config('request.jwt.claim.sub', ${by}, true)`
			await tx`set local role authenticated`
			const values = types.map((t) => ({
				uid_by: by,
				uid_for: forUid,
				uid_less: a,
				uid_more: b,
				action_type: t,
			}))
			return (
				await tx`insert into friend_request_action ${tx(values)} returning action_type`
			).map((r) => r.action_type)
		})
		.catch((e) => 'REFUSED: ' + e.message)
const view = async () =>
	(
		await sql`select status, most_recent_action_type from friend_summary where uid_less=${a} and uid_more=${b}`
	)[0]
console.log(
	'a sends [invite, cancel] in one request ->',
	await req(a, b, ['invite', 'cancel'])
)
console.log('friend_summary now                       ->', await view())
console.log(
	'a invites again (the app shows "unconnected" if its fold picked the cancel) ->',
	await req(a, b, ['invite'])
)
console.log(
	'b invites                                ->',
	await req(b, a, ['invite'])
)
console.log('friend_summary now                       ->', await view())
await sql`delete from user_profile where uid in (${a}, ${b})`
await sql.end()
