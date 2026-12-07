// Classifies every state of a feature's lattice by whatever keeps it out,
// from graphs made with each defense switched off in turn.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { explore, type Graph } from './explore.ts'
import { QUINT_VERSION } from './quint.ts'
import { loadSpec } from './spec.ts'
import { compareRuns, TLC_CHECKER, tlcRuns } from './tlc.ts'
import type { Meta } from './types.ts'

export type CheckOptions = {
	/** Also run TLC on the spec, and fail if it finds different graphs. Needs Java 17 or newer. */
	crossCheck?: boolean
}

export async function check(
	name: string,
	featureDir: string,
	outDir: string,
	log = console.log,
	{ crossCheck = false }: CheckOptions = {}
) {
	// A check that fails must not leave the last good model behind, where a
	// comparison or `fold` would read it as this spec's.
	await rm(join(outDir, `${name}.model.json`), { force: true })
	const meta: Meta = JSON.parse(
		await readFile(join(featureDir, 'meta.json'), 'utf8')
	)
	const spec = await loadSpec(featureDir, meta)

	// ---- the lattice --------------------------------------------------------

	const radix = meta.dims.map((d) => d.values.length)
	const total = radix.reduce((a, b) => a * b, 1)
	const stride = radix.map((_, i) =>
		radix.slice(i + 1).reduce((a, b) => a * b, 1)
	)

	function indexOf(assign: Record<string, string>): number {
		let idx = 0
		meta.dims.forEach((d, i) => {
			const v = d.values.indexOf(assign[d.name])
			if (v < 0)
				throw new Error(
					`${d.name}=${assign[d.name]} is not a value meta.json lists`
				)
			idx += v * stride[i]
		})
		return idx
	}
	const coord = (idx: number, dim: number) =>
		Math.floor(idx / stride[dim]) % radix[dim]

	// ---- guards, read out of the spec --------------------------------------

	const actions = spec.actions.map(({ name, guards }) => ({
		name,
		// A guard's description is its trailing spec comment, or failing that its meta entry.
		guards: guards.map(({ kind, expr, comment }) => {
			const extra =
				meta.guards[`${name}/${kind}`] ??
				(comment ? { says: comment, evidence: '' } : null)
			if (!extra) throw new Error(`no description for guard ${name}/${kind}`)
			return Object.assign({ kind, expr }, extra)
		}),
	}))

	// ---- the runs -----------------------------------------------------------

	const runs = await explore(spec, meta, join(outDir, 'quint', name))
	let checker = `Quint ${QUINT_VERSION} evaluator`
	if (crossCheck) {
		const differences = compareRuns(
			runs,
			await tlcRuns(name, spec, meta, outDir)
		)
		if (differences.length)
			throw new Error(
				`${name}: the Quint evaluator and TLC disagree:\n  ${differences.join('\n  ')}`
			)
		checker += `, cross-checked with ${TLC_CHECKER}`
	}
	const byName = Object.fromEntries(runs.map((r) => [r.name, r]))
	const reach = (name: string) => byName[name].graph.states

	// ---- classify every state in the lattice --------------------------------

	const initIdx = indexOf(meta.init)
	if (!reach('full').has(initIdx))
		throw new Error('init state not in the reachable set')

	const CLASSES = [
		'ok',
		'bad',
		'untested',
		'tested',
		'dbwall',
		'nopath',
		'db',
	] as const
	type Class = (typeof CLASSES)[number]

	const dbViol = Array.from({ length: total }, () => 0)
	meta.constraints.forEach((c, bit) => {
		for (const s of reach(`viol-${c.name}`)) dbViol[s] |= 1 << bit
	})
	const invViol = Array.from({ length: total }, () => 0)
	meta.invariants.forEach((inv, bit) => {
		for (const s of reach(`bad-${inv.name}`)) invViol[s] |= 1 << bit
	})

	const cls: Class[] = []
	const loadBearing: number[] = []
	for (let s = 0; s < total; s++) {
		let c: Class
		if (dbViol[s]) c = 'db'
		else if (reach('full').has(s)) c = invViol[s] ? 'bad' : 'ok'
		else if (reach('noUntested').has(s)) c = 'untested'
		else if (reach('noApp').has(s)) c = 'tested'
		else if (reach('nothing').has(s)) c = 'dbwall'
		else c = 'nopath'
		cls.push(c)
		loadBearing.push(dbViol[s] && reach('noDb').has(s) ? 1 : 0)
	}

	// Switching a defense off can only add behaviours. If this fails the spec uses a guard non-monotonically.
	for (const [weak, strong] of [
		['noUntested', 'full'],
		['noApp', 'noUntested'],
		['nothing', 'noApp'],
		['nothing', 'noDb'],
		['noDb', 'full'],
	])
		for (const s of reach(strong))
			if (!reach(weak).has(s))
				throw new Error(`${strong} is not inside ${weak}`)
	for (const s of reach('full'))
		if (dbViol[s])
			throw new Error('a DB-invalid state is reachable with the DB on')

	const counts = Object.fromEntries(
		CLASSES.map((c) => [c, cls.filter((x) => x === c).length])
	)

	// ---- which variables does each action touch? ----------------------------
	// Exhaustive over every DB-valid state: an action touches a variable if it
	// changes it, or if changing only that variable changes what the action does.

	const uni = byName.universe.graph
	const succ = new Map<string, Map<number, number[]>>()
	for (const [from, to, act] of uni.edges) {
		if (!succ.has(act)) succ.set(act, new Map())
		const m = succ.get(act)!
		if (!m.has(from)) m.set(from, [])
		m.get(from)!.push(to)
	}
	const without = (idx: number, dim: number) =>
		idx - coord(idx, dim) * stride[dim]

	const touches = actions.map((a) => {
		const m = succ.get(a.name) ?? new Map<number, number[]>()
		const writes = new Set<number>()
		const reads = new Set<number>()
		for (const [from, tos] of m)
			for (const to of tos)
				meta.dims.forEach((_, d) => {
					if (coord(from, d) !== coord(to, d)) writes.add(d)
				})
		meta.dims.forEach((_, d) => {
			const seen = new Map<number, string>()
			for (const s of uni.states) {
				const effect = (m.get(s) ?? [])
					.map((t) => without(t, d))
					.toSorted((x, y) => x - y)
					.join(',')
				const key = without(s, d)
				if (!seen.has(key)) seen.set(key, effect)
				else if (seen.get(key) !== effect) {
					reads.add(d)
					break
				}
			}
		})
		return { writes: [...writes], reads: [...reads] }
	})

	// Variables that some action touches together end up in one factor.
	const parent = meta.dims.map((_, i) => i)
	const find = (x: number): number =>
		parent[x] === x ? x : (parent[x] = find(parent[x]))
	for (const t of touches) {
		const all = [...new Set([...t.writes, ...t.reads])]
		for (const d of all.slice(1)) parent[find(d)] = find(all[0])
	}
	const factorMap = new Map<number, number[]>()
	meta.dims.forEach((_, d) => {
		const r = find(d)
		if (!factorMap.has(r)) factorMap.set(r, [])
		factorMap.get(r)!.push(d)
	})
	const factors = [...factorMap.values()].map((dims) => {
		const proj = (s: number) =>
			dims.reduce((acc, d) => acc * radix[d] + coord(s, d), 0)
		return {
			dims,
			size: dims.reduce((acc, d) => acc * radix[d], 1),
			reachable: new Set([...reach('full')].map(proj)).size,
		}
	})
	// Second, independent confirmation: the reachable set is exactly the product of its shadows.
	const productOfShadows = factors.reduce((acc, f) => acc * f.reachable, 1)
	const factorisationHolds = productOfShadows === reach('full').size

	// ---- findings -----------------------------------------------------------

	const edgeCount = (run: string, act: string) =>
		byName[run].graph.edges.filter((e) => e[2] === act).length
	const deadActions = actions
		.filter(
			(a) => edgeCount('full', a.name) === 0 && edgeCount('noDb', a.name) > 0
		)
		.map((a) => {
			// Which constraints do this action's would-be results break?
			const broken = new Set<string>()
			for (const [, to, act] of byName.noDb.graph.edges)
				if (act === a.name)
					meta.constraints.forEach((c, bit) => {
						if (dbViol[to] & (1 << bit)) broken.add(c.name)
					})
			return { action: a.name, constraints: [...broken] }
		})

	// For each invariant: the strongest set of defenses you can remove before it breaks.
	const ladder = ['full', 'noUntested', 'noApp', 'nothing'] as const
	const invariants = meta.invariants.map((inv, bit) => {
		const brokenAt = ladder.find((r) =>
			[...reach(r)].some((s) => invViol[s] & (1 << bit))
		)
		return {
			...inv,
			holds: !byName.full.violated.includes(inv.name),
			brokenAt: brokenAt ?? null,
			violating: cls.filter((c, s) => c === 'bad' && invViol[s] & (1 << bit))
				.length,
		}
	})

	// ---- write --------------------------------------------------------------

	const actionIndex = new Map(actions.map((a, i) => [a.name, i]))
	const flat = (edges: Graph['edges']) =>
		edges.flatMap(([a, b, act]) => {
			const i = actionIndex.get(act)
			if (i === undefined)
				throw new Error(
					`a step is labelled ${act}, which is not one of the actions Next names`
				)
			return [a, b, i]
		})

	const data = {
		title: meta.title,
		source: meta.source ?? null,
		view: (meta as { view?: unknown }).view ?? null,
		note: (meta as { note?: unknown }).note ?? null,
		replaces: meta.replaces ?? null,
		label: meta.label ?? null,
		module: meta.module,
		spec: spec.file,
		checker: {
			name: checker,
			runs: runs.map((r) => ({
				name: r.name,
				distinct: r.distinct,
				edges: r.graph.edges.length,
				ms: r.ms,
			})),
		},
		dims: meta.dims,
		total,
		init: initIdx,
		classes: CLASSES,
		counts,
		cls: cls.map((c) => CLASSES.indexOf(c)).join(''),
		dbViol,
		invViol,
		loadBearing: loadBearing.join(''),
		constraints: meta.constraints.map((c, bit) => ({
			...c,
			excludes: dbViol.filter((v) => v & (1 << bit)).length,
			loadBearing: dbViol.filter((v, s) => v & (1 << bit) && loadBearing[s])
				.length,
		})),
		invariants,
		actions: actions.map(({ name, guards }, i) => ({
			name,
			guards,
			writes: touches[i].writes,
			reads: touches[i].reads,
		})),
		factors,
		factorisationHolds,
		universe: uni.states.size,
		deadActions,
		universeEdges: flat(uni.edges),
		universeDbEdges: flat(byName.universeDb.graph.edges),
		graphs: {
			full: flat(byName.full.graph.edges),
			noUntested: flat(byName.noUntested.graph.edges),
			noApp: flat(byName.noApp.graph.edges),
			noDb: flat(byName.noDb.graph.edges),
			nothing: flat(byName.nothing.graph.edges),
		},
	}

	await mkdir(outDir, { recursive: true })
	await writeFile(join(outDir, `${name}.model.json`), JSON.stringify(data))

	log(
		`${meta.title}: ${total} states, ${reach('full').size} reachable (${checker}, ${runs.length} runs)`
	)
	log(
		'  ' +
			Object.entries(counts)
				.filter(([, n]) => n)
				.map(([c, n]) => `${c} ${n}`)
				.join(' · ')
	)
	for (const inv of invariants)
		log(
			`  ${inv.holds ? 'holds   ' : 'VIOLATED'} ${inv.name}${inv.holds ? '' : ` in ${inv.violating} reachable states`}`
		)
	if (deadActions.length)
		log(
			'  dead actions: ' +
				deadActions
					.map((d) => `${d.action} (blocked by ${d.constraints.join(', ')})`)
					.join('; ')
		)
	return data
}
