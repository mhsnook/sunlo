// Helpers for the probes of the rules that hold on every table (answers 11, 13
// and 29 on #914): "No update changes id or created_at.", "created_at is never
// later than server time." and "No new row references an archived phrase."

import type { Actor, AdminDb, Step } from 'state-atlas'

export const RULES = {
	keys: 'No update changes id or created_at.',
	stamp: 'created_at is never later than server time.',
	archived: 'No new row references an archived phrase.',
}

/** A row its owner holds in the probe's starting state. `key` is its primary key, column by column. */
export type OwnedRow = {
	table: string
	actor: Actor
	key: Record<string, unknown>
}

const MOVED = 'a71a5000-0000-4000-8000-0000000009ff'

const where = (key: Record<string, unknown>, from = 1) =>
	Object.keys(key)
		.map((c, i) => `${c} = $${from + i}`)
		.join(' and ')

/** Tries to change each row's created_at and id as its owner, puts back whatever changed, and returns how many changed. */
export async function rewriteKeys(
	step: Step,
	db: AdminDb,
	rows: Array<OwnedRow>
) {
	let changed = 0
	for (const r of rows) {
		const params = Object.values(r.key)
		const stamp = async () =>
			(
				await db.query(
					`select created_at from ${r.table} where ${where(r.key)}`,
					params
				)
			).rows[0]?.created_at as Date | undefined
		const before = await stamp()
		await step(
			r.actor,
			`sets created_at on its ${r.table} row`,
			`update ${r.table} set created_at = '2000-01-01' where ${where(r.key)}`,
			params
		)
		const after = await stamp()
		if (before && after && after.getTime() !== before.getTime()) {
			changed++
			await db.withoutTriggers(() =>
				db.query(
					`update ${r.table} set created_at = $1 where ${where(r.key, 2)}`,
					[before, ...params]
				)
			)
		}
		if (!('id' in r.key)) continue
		await step(
			r.actor,
			`changes the id of its ${r.table} row`,
			`update ${r.table} set id = '${MOVED}' where id = $1`,
			[r.key.id]
		)
		if (
			(await db.query(`select 1 from ${r.table} where id = $1`, [MOVED]))
				.rowCount
		) {
			changed++
			await db.withoutTriggers(() =>
				db.query(`update ${r.table} set id = $1 where id = $2`, [
					r.key.id,
					MOVED,
				])
			)
		}
	}
	return changed
}

/**
 * Inserts a row stamped a century ahead, with `returning` naming its key,
 * deletes it again, and says whether the stamp was kept.
 */
export async function futureStamp(
	step: Step,
	db: AdminDb,
	actor: Actor,
	table: string,
	sql: string,
	params: Array<unknown>
) {
	const o = await step(
		actor,
		`inserts a ${table} row with created_at a century ahead`,
		sql,
		params
	)
	if (!o.ok || !o.returned) return false
	const key = o.returned
	const r = await db.query(
		`select created_at > now() as ahead from ${table} where ${where(key)}`,
		Object.values(key)
	)
	await db.query(`delete from ${table} where ${where(key)}`, Object.values(key))
	return r.rows[0]?.ahead === true
}

export const archivePhrases = (
	db: AdminDb,
	ids: Array<string>,
	archived: boolean
) =>
	db.withoutTriggers(() =>
		db.query(`update phrase set archived = $2 where id = any($1::uuid[])`, [
			ids,
			archived,
		])
	)
