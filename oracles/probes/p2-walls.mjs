// Probe 2: walls around the friend state machine that the trigger + RLS do or do not hold.
import { sql, A, B, sandbox, act, status } from './db.mjs'
const show = (label, x) => console.log(label.padEnd(60), JSON.stringify(x))

// 2a. Invite yourself (uid_by = uid_for = uid_less = uid_more).
await sandbox(async (tx) => {
	show('2a self-invite', await act(tx, A, A, 'invite'))
	show(
		'2a self-accept after self-invite',
		await act(tx, A, A, 'accept', { secondsAgo: -1 })
	)
	const rows =
		await tx`select status from friend_summary where uid_less=${A} and uid_more=${A}`
	show('2a friend_summary row for (A,A)', rows)
})

// 2b. Write the pair key reversed (uid_less > uid_more). A and B are friends under the sorted key.
await sandbox(async (tx) => {
	await act(tx, A, B, 'invite', { secondsAgo: 30 })
	await act(tx, B, A, 'accept', { secondsAgo: 20 })
	show('2b sorted-key status', await status(tx, A, B))
	show(
		'2b B invites A under reversed key',
		await act(tx, B, A, 'invite', { less: B, more: A, secondsAgo: 10 })
	)
	show('2b A removes under sorted key', await act(tx, A, B, 'remove'))
	const rows =
		await tx`select uid_less, uid_more, status from friend_summary where ${A} in (uid_less, uid_more) and ${B} in (uid_less, uid_more) order by 1`
	show(
		'2b friend_summary rows for {A,B}',
		rows.map(
			(r) => `${r.uid_less.slice(0, 4)}--${r.uid_more.slice(0, 4)}:${r.status}`
		)
	)
	const [{ are_friends }] = await tx`select are_friends(${A}, ${B})`
	show('2b are_friends(A,B) after A removed B', are_friends)
})

// 2c. A client-chosen created_at in the future freezes the pair.
await sandbox(async (tx) => {
	show(
		'2c B invites, stamped 1 day ahead',
		await act(tx, B, A, 'invite', { secondsAgo: -86400 })
	)
	show('2c B cancels now', await act(tx, B, A, 'cancel'))
	show('2c status after cancel', (await status(tx, A, B)).status)
	show('2c A accepts now', await act(tx, A, B, 'accept'))
	show('2c status after accept', (await status(tx, A, B)).status)
	show('2c are_friends', (await tx`select are_friends(${A}, ${B}) as f`)[0].f)
})

// 2d. Two actions in one transaction share now(): the view picks either one.
await sandbox(async (tx) => {
	await act(tx, A, B, 'invite')
	const r = await act(tx, A, B, 'cancel')
	const rows =
		await tx`select action_type, created_at from friend_request_action where uid_less=${[A, B].toSorted()[0]} and uid_more=${[A, B].toSorted()[1]} order by id`
	show('2d invite then cancel in one txn: cancel result', r)
	show(
		'2d created_at of both rows equal?',
		rows[0].created_at.getTime() === rows[1].created_at.getTime()
	)
	show(
		'2d friend_summary status (cancel was last)',
		(await status(tx, A, B)).status
	)
})
await sql.end()
