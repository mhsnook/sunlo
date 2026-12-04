// Fires every (state, action) pair of a feature's spec at a real Postgres,
// as the person the action belongs to and under row-level security, and
// compares what the database does with what the spec says. Then tries what
// the spec has no name for: the adapter's off-spec actions from every state,
// undeclared columns from the catalog, hand-written probes and races.

import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { probeTable, type ColumnFinding } from './catalog.ts'
import { lattice } from './lattice.ts'
import { admin, attempt, become, say } from './session.ts'
import type { Adapter, Outcome, RaceResult, State } from './types.ts'

export type Trial = {
	from: number
	action: string
	spec: number | null
	observed: number | null
	accepted: boolean
	refusal?: string
}

export type ProbeResult = {
	name: string
	intent: string
	steps: { who: string; what: string; outcome: string }[]
	held: boolean
	from: number
	after: State
	state: number
	consequence?: string
}

export type OffSpecResult = {
	name: string
	intent: string
	attempts: number
	refused: number
	unchanged: number
	changed: number
	/** Distinct effects, as the variables that moved, with one example each. */
	moves: { change: string; n: number; from: number; to: number }[]
	edges: number[]
	refusals: Record<string, number>
}

/** Changes whenever the spec's states or database-level steps change, so old results are not shown against a new spec. */
export const specHash = (model: { dims: unknown; universeDbEdges: number[] }) =>
	createHash('sha1')
		.update(JSON.stringify([model.dims, model.universeDbEdges]))
		.digest('hex')
		.slice(0, 12)

export type Observed = {
	spec: string
	database: string
	sequential: {
		trials: number
		agree: number
		refused: number
		accepted: number
		outOfScope: number
		cannotExist: number
		breaches: Trial[]
		overStrict: Trial[]
		wrongTarget: Trial[]
		refusals: Record<string, number>
		refusedBy: Record<string, string>
	}
	offSpec: OffSpecResult[]
	columns: ColumnFinding[]
	probes: ProbeResult[]
	races: (RaceResult & { state: number })[]
	ms: number
}

export async function hammer(
	name: string,
	featureDir: string,
	outDir: string,
	log = console.log
): Promise<Observed> {
	const started = Date.now()
	const model = JSON.parse(
		await readFile(join(outDir, `${name}.model.json`), 'utf8')
	)
	const adapter: Adapter = (
		await import(pathToFileURL(join(featureDir, 'adapter.ts')).href)
	).default
	const { decode, encode, differs } = lattice(model.dims)

	const specNext = new Map<string, number>()
	for (let i = 0; i < model.universeDbEdges.length; i += 3)
		specNext.set(
			`${model.universeDbEdges[i]}/${model.actions[model.universeDbEdges[i + 2]].name}`,
			model.universeDbEdges[i + 1]
		)
	const specActions = new Set<string>(
		model.actions.map((a: { name: string }) => a.name)
	)
	for (const a of Object.keys(adapter.actions))
		if (!specActions.has(a))
			throw new Error(
				`adapter action ${a} is not an action of the spec; put it under offSpec`
			)
	const unhandled = [...specActions].filter((a) => !(a in adapter.actions))

	const c = new pg.Client(adapter.database)
	await c.connect()
	const db = admin(c)

	async function fire(
		s: number,
		action: Adapter['actions'][string]
	): Promise<{ out: Outcome; after: number }> {
		const st = decode(s)
		await c.query('begin')
		try {
			await adapter.stage(db, st)
			await become(c, action.as(st))
			const out = await action.run((sql, params) => attempt(c, sql, params), st)
			await c.query('reset role')
			return { out, after: encode(await adapter.read(db, st)) }
		} finally {
			await c.query('rollback')
		}
	}

	// ---- 1. every state the database can hold, every action -----------------

	const stageable = [...Array(model.total).keys()].filter(
		(s) => !model.dbViol[s]
	)
	const trials: Trial[] = []
	let outOfScope = 0
	for (const s of stageable) {
		const st = decode(s)
		for (const [actionName, action] of Object.entries(adapter.actions)) {
			if (action.scope && !action.scope(st)) {
				outOfScope++
				continue
			}
			const { out, after } = await fire(s, action)
			trials.push({
				from: s,
				action: actionName,
				spec: specNext.get(`${s}/${actionName}`) ?? null,
				observed: after === s ? null : after,
				accepted: out.ok,
				refusal: out.ok ? undefined : out.message,
			})
		}
	}
	const agree = trials.filter((t) => t.spec === t.observed)
	const refusals: Record<string, number> = {}
	const refusedBy: Record<string, string> = {}
	for (const t of trials)
		if (t.refusal) {
			refusals[t.refusal] = (refusals[t.refusal] ?? 0) + 1
			refusedBy[`${t.from}/${t.action}`] = t.refusal
		}

	// ---- 2. actions the spec does not have, from every state ----------------

	const offSpec: OffSpecResult[] = []
	for (const [actionName, action] of Object.entries(adapter.offSpec ?? {})) {
		const r: OffSpecResult = {
			name: actionName,
			intent: action.intent,
			attempts: 0,
			refused: 0,
			unchanged: 0,
			changed: 0,
			moves: [],
			edges: [],
			refusals: {},
		}
		const moves = new Map<string, OffSpecResult['moves'][number]>()
		for (const s of stageable) {
			const st = decode(s)
			if (action.scope && !action.scope(st)) continue
			const { out, after } = await fire(s, action)
			r.attempts++
			if (!out.ok) {
				r.refused++
				r.refusals[out.message] = (r.refusals[out.message] ?? 0) + 1
			}
			if (after === s) {
				if (out.ok) r.unchanged++
				continue
			}
			r.changed++
			r.edges.push(s, after)
			const to = decode(after)
			const change = differs(st, to)
				.map((d) => `${d} ${st[d]} → ${to[d]}`)
				.join(', ')
			const m = moves.get(change)
			if (m) m.n++
			else moves.set(change, { change, n: 1, from: s, to: after })
		}
		r.moves = [...moves.values()].toSorted((a, b) => b.n - a.n)
		offSpec.push(r)
	}

	// ---- 3. columns no action declares --------------------------------------

	const columns: ColumnFinding[] = []
	for (const t of adapter.tables ?? [])
		columns.push(...(await probeTable(c, adapter, t)))

	// ---- 4. hand-written probes ---------------------------------------------

	const probes: ProbeResult[] = []
	for (const p of adapter.probes ?? []) {
		await c.query('begin')
		try {
			await adapter.stage(db, p.from)
			const steps: ProbeResult['steps'] = []
			const held = await p.run(async (actor, what, sql, params = []) => {
				await become(c, actor)
				const out = await attempt(c, sql, params)
				await c.query('reset role')
				steps.push({ who: actor.name, what, outcome: say(out) })
				return out
			}, db)
			const after = await adapter.read(db, p.from)
			probes.push({
				name: p.name,
				intent: p.intent,
				steps,
				held,
				from: encode(p.from),
				after,
				state: encode(after),
				consequence: p.consequence,
			})
		} finally {
			await c.query('rollback')
		}
	}

	// ---- 5. races, on connections of their own ------------------------------

	const extra: pg.Client[] = []
	const races = adapter.races
		? await adapter.races(
				async () => {
					const x = new pg.Client(adapter.database)
					await x.connect()
					extra.push(x)
					return x
				},
				{ become, attempt, say }
			)
		: []
	for (const x of extra) await x.end()
	await c.end()

	const observed: Observed = {
		spec: specHash(model),
		database: adapter.describe,
		sequential: {
			trials: trials.length,
			agree: agree.length,
			refused: trials.filter((t) => !t.accepted).length,
			accepted: trials.filter((t) => t.accepted).length,
			outOfScope,
			cannotExist: model.total - stageable.length,
			breaches: trials.filter((t) => t.spec === null && t.observed !== null),
			overStrict: trials.filter((t) => t.spec !== null && t.observed === null),
			wrongTarget: trials.filter(
				(t) => t.spec !== null && t.observed !== null && t.spec !== t.observed
			),
			refusals,
			refusedBy,
		},
		offSpec,
		columns,
		probes,
		races: races.map((r) => ({ ...r, state: encode(r.after) })),
		ms: Date.now() - started,
	}
	await writeFile(
		join(outDir, `${name}.observed.json`),
		JSON.stringify(observed)
	)

	const q = observed.sequential
	log(
		`${model.title}: ${q.agree}/${q.trials} attempts match the spec (${q.refused} refused, ${q.accepted} accepted) in ${Math.round(observed.ms / 1000)}s`
	)
	if (unhandled.length)
		log(
			`  not attempted, the adapter has no way to perform them: ${unhandled.join(', ')}`
		)
	if (q.breaches.length)
		log(`  spec blocks, database allows: ${q.breaches.length}`)
	if (q.overStrict.length)
		log(`  spec allows, database blocks: ${q.overStrict.length}`)
	if (q.wrongTarget.length)
		log(`  both allow, different result: ${q.wrongTarget.length}`)
	for (const r of offSpec)
		log(
			`  ${r.changed ? 'BREACHED' : 'held    '} ${r.name}: ${r.changed}/${r.attempts} changed state${r.moves[0] ? ` (${r.moves[0].change})` : ''}`
		)
	for (const f of columns.filter((x) => x.result === 'kept'))
		log(
			`  WRITABLE ${f.table}.${f.column ?? '(row)'} on ${f.op}${f.sent ? ` = ${f.sent}` : ''}`
		)
	for (const p of probes) log(`  ${p.held ? 'held    ' : 'BREACHED'} ${p.name}`)
	for (const r of observed.races)
		log(`  ${r.held ? 'held    ' : 'BREACHED'} race: ${r.title}`)
	return observed
}
