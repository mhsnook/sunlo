// Tries every column a client could write that no action declares, using the
// Postgres catalog to find the columns and pick a value worth trying.

import type pg from 'pg'
import { admin, attempt, become } from './session.ts'
import type { Adapter, State, TableProbe } from './types.ts'

type Column = {
	name: string
	type: string
	kind: string
	notnull: boolean
	default: string | null
	generated: boolean
	ref_table: string | null
	ref_col: string | null
	pk: boolean
}

export type ColumnFinding = {
	table: string
	op: 'insert' | 'update' | 'delete'
	column: string | null
	sent: string | null
	result: 'refused' | 'no rows' | 'overridden' | 'kept'
	detail: string
	/** The feature's state before and after, when the write was kept. */
	from?: State
	after?: State
	moved?: boolean
}

const COLUMNS = `
	select a.attname as name, format_type(a.atttypid, null) as type, t.typtype as kind, a.attnotnull as notnull,
		pg_get_expr(d.adbin, d.adrelid) as default, a.attgenerated <> '' as generated,
		fk.ref_table, fk.ref_col,
		exists (select 1 from pg_index i where i.indrelid = a.attrelid and i.indisprimary and a.attnum = any(i.indkey)) as pk
	from pg_attribute a
	join pg_type t on t.oid = a.atttypid
	left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
	left join lateral (
		select con.confrelid::regclass::text as ref_table, af.attname as ref_col
		from pg_constraint con
		join pg_attribute af on af.attrelid = con.confrelid and af.attnum = con.confkey[1]
		where con.contype = 'f' and con.conrelid = a.attrelid and con.conkey = array[a.attnum]
		limit 1
	) fk on true
	where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped
	order by a.attnum`

const same = (col: Column, a: unknown, b: unknown) =>
	col.type.startsWith('timestamp') || col.type === 'date'
		? new Date(String(a)).getTime() === new Date(String(b)).getTime()
		: String(a) === String(b)

/** A value different from `current` that a careless or hostile client might send. */
async function fuzz(
	c: pg.Client,
	col: Column,
	current: unknown,
	actorSub: string
): Promise<unknown | undefined> {
	if (col.generated) return undefined
	if (col.ref_table) {
		const r = await c.query(
			`select ${col.ref_col}::text as v from ${col.ref_table} where ${col.ref_col}::text <> all($1::text[]) order by 1 limit 1`,
			[
				[current, actorSub]
					.filter((v) => v !== undefined && v !== null)
					.map(String),
			]
		)
		return r.rows[0]?.v
	}
	if (col.type.startsWith('timestamp') || col.type === 'date')
		return '2126-01-01T00:00:00.000Z'
	if (col.type === 'uuid') return '00000000-0000-4000-8000-0000000a71a5'
	if (col.type === 'boolean')
		return current === undefined ? !(col.default === 'true') : !current
	if (['integer', 'bigint', 'smallint', 'numeric'].includes(col.type))
		return 9999
	if (col.kind === 'e') {
		const r = await c.query(
			`select enumlabel as v from pg_enum where enumtypid = $1::regtype and enumlabel is distinct from $2 order by enumsortorder limit 1`,
			[col.type, current ?? null]
		)
		return r.rows[0]?.v
	}
	return undefined
}

const whereSql = (where: Record<string, unknown>, offset = 0) =>
	Object.keys(where)
		.map((k, i) => `"${k}" = $${i + 1 + offset}`)
		.join(' and ')

export async function probeTable(
	c: pg.Client,
	adapter: Adapter,
	t: TableProbe
): Promise<ColumnFinding[]> {
	const db = admin(c)
	const columns: Column[] = (await c.query(COLUMNS, [t.table])).rows
	const findings: ColumnFinding[] = []
	const trial = async <T>(from: State, fn: () => Promise<T>) => {
		await c.query('begin')
		try {
			await adapter.stage(db, from)
			return await fn()
		} finally {
			await c.query('rollback')
		}
	}
	const landed = async (from: State) => {
		const after = await adapter.read(db, from)
		return {
			from,
			after,
			moved: Object.keys(after).some((k) => after[k] !== from[k]),
		}
	}

	if (t.insert) {
		const { from, row } = t.insert
		const base = await trial(from, async () => {
			await become(c, t.actor)
			const out = await attempt(c, insertSql(t.table, row), Object.values(row))
			await c.query('reset role')
			return out
		})
		if (!base.ok)
			throw new Error(
				`${t.table}: the sample insert is itself refused (${base.message}), so its columns cannot be probed`
			)

		for (const col of columns) {
			const declared = col.name in row
			// A declared column is still worth one try when it names the actor: can it name someone else?
			if (declared && row[col.name] !== t.actor.sub) continue
			// A client-chosen id is how a local-first app inserts; it is not a finding.
			if (col.pk && col.type === 'uuid') continue
			const value = await fuzz(c, col, row[col.name], t.actor.sub)
			if (value === undefined) continue
			findings.push(
				await trial(from, async () => {
					const before =
						(
							await c.query(
								`select array_agg(ctid::text) as ids from ${t.table}`
							)
						).rows[0].ids ?? []
					await become(c, t.actor)
					const sent = { ...row, [col.name]: value }
					const out = await attempt(
						c,
						insertSql(t.table, sent),
						Object.values(sent)
					)
					await c.query('reset role')
					const f = {
						table: t.table,
						op: 'insert' as const,
						column: col.name,
						sent: String(value),
					}
					if (!out.ok)
						return { ...f, result: 'refused' as const, detail: out.message }
					const created = (
						await c.query(
							`select to_jsonb(x) as j from ${t.table} x where not (ctid::text = any($1))`,
							[before]
						)
					).rows
					const hit = created.find((r) => same(col, r.j[col.name], value))
					if (!hit)
						return {
							...f,
							result: 'overridden' as const,
							detail: `the server stored ${created[0]?.j[col.name]} instead`,
						}
					return {
						...f,
						result: 'kept' as const,
						detail: declared
							? "a row was written in another person's name"
							: 'the client chose a value no action sends',
						...(await landed(from)),
					}
				})
			)
		}
	}

	if (t.update) {
		const { from, where, declared } = t.update
		for (const col of columns) {
			if (declared.includes(col.name)) continue
			const current = await trial(
				from,
				async () =>
					(
						await c.query(
							`select to_jsonb(x) as j from ${t.table} x where ${whereSql(where)}`,
							Object.values(where)
						)
					).rows[0]?.j
			)
			if (!current)
				throw new Error(
					`${t.table}: no row matches the update probe's where clause in its starting state`
				)
			const value = await fuzz(c, col, current[col.name], t.actor.sub)
			if (value === undefined) continue
			findings.push(
				await trial(from, async () => {
					await become(c, t.actor)
					const out = await attempt(
						c,
						`update ${t.table} set "${col.name}" = $1 where ${whereSql(where, 1)}`,
						[value, ...Object.values(where)]
					)
					await c.query('reset role')
					const f = {
						table: t.table,
						op: 'update' as const,
						column: col.name,
						sent: String(value),
					}
					if (!out.ok)
						return { ...f, result: 'refused' as const, detail: out.message }
					if (out.rows === 0)
						return {
							...f,
							result: 'no rows' as const,
							detail: 'row-level security hid the row from the update',
						}
					const key =
						col.name in where ? { ...where, [col.name]: value } : where
					const now = (
						await c.query(
							`select to_jsonb(x) as j from ${t.table} x where ${whereSql(key)}`,
							Object.values(key)
						)
					).rows[0]?.j
					if (!now || !same(col, now[col.name], value))
						return {
							...f,
							result: 'overridden' as const,
							detail: `the server kept ${now?.[col.name] ?? current[col.name]}`,
						}
					return {
						...f,
						result: 'kept' as const,
						detail: `was ${current[col.name]}`,
						...(await landed(from)),
					}
				})
			)
		}
		if (!t.deletes)
			findings.push(
				await trial(from, async () => {
					await become(c, t.actor)
					const out = await attempt(
						c,
						`delete from ${t.table} where ${whereSql(where)}`,
						Object.values(where)
					)
					await c.query('reset role')
					const f = {
						table: t.table,
						op: 'delete' as const,
						column: null,
						sent: null,
					}
					if (!out.ok)
						return { ...f, result: 'refused' as const, detail: out.message }
					if (out.rows === 0)
						return {
							...f,
							result: 'no rows' as const,
							detail: 'no policy lets the owner delete the row',
						}
					return {
						...f,
						result: 'kept' as const,
						detail:
							'the row is gone, though the app only ever flags rows as removed',
						...(await landed(from)),
					}
				})
			)
	}
	return findings
}

const insertSql = (table: string, row: Record<string, unknown>) =>
	`insert into ${table} (${Object.keys(row)
		.map((k) => `"${k}"`)
		.join(', ')}) values (${Object.keys(row)
		.map((_, i) => `$${i + 1}`)
		.join(', ')})`
