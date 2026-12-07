import type pg from 'pg'
import type { Actor, AdminDb, Outcome } from './types.ts'

/** Sets the claims Supabase's auth.uid() and auth.jwt() read, then drops to the authenticated role. */
export async function become(c: pg.Client, actor: Actor) {
	const claims = JSON.stringify({
		sub: actor.sub,
		role: 'authenticated',
		is_anonymous: actor.anonymous ?? false,
	})
	await c.query(
		`select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)`,
		[actor.sub, claims]
	)
	await c.query('set local role authenticated')
}

export async function attempt(
	c: pg.Client,
	sql: string,
	params: unknown[] = []
): Promise<Outcome> {
	await c.query('savepoint attempt')
	try {
		const r = await c.query(sql, params)
		await c.query('release savepoint attempt')
		return { ok: true, rows: r.rowCount ?? 0, returned: r.rows?.[0] }
	} catch (e) {
		await c.query('rollback to savepoint attempt')
		const err = e as { code?: string; message: string }
		return { ok: false, code: err.code ?? '?', message: err.message }
	}
}

export const say = (o: Outcome) =>
	o.ok
		? `accepted (${o.rows} row${o.rows === 1 ? '' : 's'})`
		: `refused: ${o.message}`

export function admin(c: pg.Client): AdminDb {
	return {
		query: c.query.bind(c) as pg.Client['query'],
		async withoutTriggers(fn) {
			await c.query('set local session_replication_role = replica')
			try {
				return await fn()
			} finally {
				await c.query('set local session_replication_role = origin')
			}
		},
	}
}
