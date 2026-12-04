// Shared helper for the probes. Point ORACLE_DB_URL at a throwaway database.
import postgres from 'postgres'
export const URL =
	process.env.ORACLE_DB_URL ??
	'postgres://postgres@127.0.0.1:54411/oracles_sunlo'
export const sql = postgres(URL, { max: 4, onnotice: () => {} })
export const A = '27ad846a-d55b-4035-8be2-dbcc70074f74' // Lexigrande (sorts first)
export const B = '2a32f65e-a496-4afc-abd3-798d8e6d9ec5' // Office Pierre
/** Run fn inside a transaction that is always rolled back. */
export async function sandbox(fn) {
	const ROLLBACK = Symbol('rollback')
	let out
	try {
		await sql.begin(async (tx) => {
			out = await fn(tx)
			throw ROLLBACK
		})
	} catch (e) {
		if (e !== ROLLBACK) throw e
	}
	return out
}
/** Insert one action as `by` with RLS on, inside a savepoint. Returns stored type or error message. */
export async function act(
	tx,
	by,
	forUid,
	type,
	{ less, more, secondsAgo } = {}
) {
	const [l, m] = less ? [less, more] : [by, forUid].toSorted()
	try {
		return await tx.savepoint(async (sp) => {
			await sp`select set_config('request.jwt.claim.sub', ${by}, true)`
			await sp`set local role authenticated`
			const [row] =
				secondsAgo === undefined
					? await sp`insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type)
					values (${by}, ${forUid}, ${l}, ${m}, ${type}) returning action_type, created_at`
					: await sp`insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type, created_at)
					values (${by}, ${forUid}, ${l}, ${m}, ${type}, now() - make_interval(secs => ${secondsAgo})) returning action_type, created_at`
			await sp`reset role`
			return { ok: true, stored: row.action_type }
		})
	} catch (e) {
		return { ok: false, error: e.message }
	}
}
export async function status(tx, a, b) {
	const [l, m] = [a, b].toSorted()
	const rows =
		await tx`select status, most_recent_uid_by from friend_summary where uid_less=${l} and uid_more=${m}`
	return rows[0] ?? { status: 'none' }
}
