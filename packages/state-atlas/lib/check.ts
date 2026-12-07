// Runs TLC over a feature's spec with each defense switched off in turn, then
// attributes every state in the full lattice to whatever keeps it out.

import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { APALACHE, apalacheJar } from './apalache.ts'
import { specHash } from './hammer.ts'
import { loadSpec } from './spec.ts'
import type { Meta } from './types.ts'

const run = promisify(execFile)

/**
 * The prefix of the step definitions Probe.tla wraps around each action.
 * TLC names a step after the innermost definition it expands before it meets
 * anything else, and it stops at a conjunction, so `Step_X == TRUE /\ X`
 * names every step of X after X, whatever X's body is. Without it, an action
 * that is a bare assignment is named after Apalache's `:=`, and one that only
 * calls another action after the action it calls.
 */
const STEP = 'AtlasStep_'

/**
 * TLC's closing count. Its progress reports, printed once a minute on a slow
 * run, say "distinct states found" too, but start with "Progress(" and print
 * numbers with thousands separators.
 */
const FINAL_COUNT =
	/^(\d+) states generated, (\d+) distinct states found, (\d+) states left on queue/m

type Graph = {
	states: Set<number>
	/** Distinct steps, sorted, so the order TLC happened to find them in does not leak out. */
	edges: Array<[number, number, string]>
	/** Every step in the order TLC dumped it, repeats included. Only for `legacySpec`. */
	dumped: Array<[number, number, string]>
}

/** The major version of the `java` on the PATH, or null if there is none. */
async function javaMajor() {
	const out = await run('java', ['-version']).then(
		(r) => r.stderr + r.stdout,
		() => null
	)
	const m = out && /version "(\d+)(?:\.(\d+))?/.exec(out)
	if (!m) return null
	return m[1] === '1' ? Number(m[2]) : Number(m[1])
}

export async function check(
	name: string,
	featureDir: string,
	outDir: string,
	log = console.log
) {
	const work = join(outDir, 'tlc', name)
	// A check that fails must not leave the last good model behind, where a
	// comparison or `fold` would read it as this spec's.
	await rm(join(outDir, `${name}.model.json`), { force: true })
	const java = await javaMajor()
	if (java === null || java < 17)
		throw new Error(
			`atlas check runs Apalache and the TLC model checker, which need Java 17 or newer on the PATH${java === null ? '' : `; this one is Java ${java}`}`
		)
	const meta: Meta = JSON.parse(
		await readFile(join(featureDir, 'meta.json'), 'utf8')
	)
	const spec = await loadSpec(featureDir, meta, join(outDir, 'quint'))
	const jar = await apalacheJar()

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
				throw new Error(`TLC produced ${d.name}=${assign[d.name]}, not in meta`)
			idx += v * stride[i]
		})
		return idx
	}
	const coord = (idx: number, dim: number) =>
		Math.floor(idx / stride[dim]) % radix[dim]

	// ---- TLC ----------------------------------------------------------------

	type RunSpec = {
		name: string
		off?: string[]
		init?: string
		next?: string
		invariants?: string[]
	}

	async function tlc(probe: RunSpec) {
		const dir = join(work, probe.name)
		await rm(dir, { recursive: true, force: true })
		await mkdir(dir, { recursive: true })
		await writeFile(join(dir, `${meta.module}.tla`), spec.tla)
		await writeFile(
			join(dir, 'Probe.tla'),
			[
				'---- MODULE Probe ----',
				`EXTENDS ${meta.module}`,
				...spec.probeDefs,
				...spec.actions.map((a) => `${STEP}${a.name} == TRUE /\\ ${a.name}`),
				`ProbeInit == ${probe.init ?? 'Init'}`,
				`ProbeNext == ${probe.next ?? spec.actions.map((a) => `${STEP}${a.name}`).join(' \\/ ')}`,
				'====',
			].join('\n')
		)
		const off = (probe.off ?? []).map((s) => `"${s}"`).join(', ')
		await writeFile(
			join(dir, 'Probe.cfg'),
			[
				`CONSTANT Off = {${off}}`,
				'INIT ProbeInit',
				'NEXT ProbeNext',
				...(probe.invariants ?? []).map((i) => `INVARIANT ${i}`),
			].join('\n')
		)
		const started = Date.now()
		const args = [
			'-XX:+UseParallelGC',
			'-cp',
			jar,
			'tlc2.TLC',
			'-config',
			'Probe.cfg',
			'-deadlock',
			'-continue',
			'-noGenerateSpecTE',
			'-metadir',
			join(dir, 'meta'),
			'-dump',
			'dot,actionlabels',
			'graph.dot',
			'Probe',
		]
		// A run is a result only when TLC explored every state: it exited 0, or
		// 12 for a broken invariant, and left nothing on its queue. TLC prints
		// its closing count after an evaluation error too, with states unexplored.
		const { out, code } = await run('java', args, {
			cwd: dir,
			maxBuffer: 1 << 28,
		}).then(
			(r) => ({ out: r.stdout, code: 0 }),
			(e: { stdout?: string; code?: number; message: string }) => ({
				out: e.stdout ?? e.message,
				code: e.code ?? -1,
			})
		)
		const final = FINAL_COUNT.exec(out)
		if (!final || final[3] !== '0' || (code !== 0 && code !== 12)) {
			const lines = out.split('\n')
			const first = lines.findIndex((l) => l.startsWith('Error:'))
			const errors = first < 0 ? '' : lines.slice(first, first + 25).join('\n')
			throw new Error(
				`${probe.name}: TLC stopped before it explored every state (exit ${code}${final ? `, ${final[3]} states left on queue` : ', no final count'}):\n${errors || out.slice(-2000)}`
			)
		}
		const distinct = Number(final[2])
		const violated = [...out.matchAll(/Invariant (\w+) is violated/g)].map(
			(m) => m[1]
		)
		const graph = parseDot(
			probe.name,
			await readFile(join(dir, 'graph.dot'), 'utf8')
		)
		if (graph.states.size !== distinct)
			throw new Error(
				`${probe.name}: parsed ${graph.states.size} states, TLC reports ${distinct}`
			)
		return {
			name: probe.name,
			graph,
			distinct,
			violated: [...new Set(violated)],
			ms: Date.now() - started,
		}
	}

	function parseDot(run: string, dot: string): Graph {
		const byId = new Map<string, number>()
		const edges: [string, string, string][] = []
		for (const line of dot.split('\n')) {
			if (/^-?\d+ -> /.test(line)) {
				const edge = /^(-?\d+) -> (-?\d+) \[label="((?:[^"\\]|\\.)*)"/.exec(
					line
				)
				if (!edge)
					throw new Error(`${run}: cannot read the step ${line} in TLC's graph`)
				edges.push([edge[1], edge[2], edge[3]])
				continue
			}
			const node = /^(-?\d+) \[label="((?:[^"\\]|\\.)*)"/.exec(line)
			if (node) {
				// A record variable prints its fields as `x |-> "v"`.
				const assign: Record<string, string> = {}
				for (const m of node[2].matchAll(
					/(\w+) (?:=|\|->) (?:\\"(\w+)\\"|(-?\d+))/g
				))
					assign[m[1]] = m[2] ?? m[3]
				byId.set(node[1], indexOf(assign))
			}
		}
		const resolve = (id: string) => {
			const idx = byId.get(id)
			if (idx === undefined)
				throw new Error(`edge references unknown node ${id}`)
			return idx
		}
		// TLC dumps a step once for each way it finds it, such as each true
		// disjunct of a guard, so the same step can appear several times.
		const dumped = edges
			.map(
				([a, b, act]) =>
					[resolve(a), resolve(b), act] as [number, number, string]
			)
			.filter(([a, b]) => a !== b)
		for (const [, , label] of dumped)
			if (
				!label.startsWith(STEP) ||
				!spec.actions.some((a) => a.name === label.slice(STEP.length))
			)
				throw new Error(
					`${run}: TLC labelled a step ${label}, which is not one of the actions Next names`
				)
		for (const e of dumped) e[2] = e[2].slice(STEP.length)
		const distinct = new Map(dumped.map((e) => [e.join(), e]))
		return {
			states: new Set(byId.values()),
			edges: [...distinct.values()].toSorted(
				(x, y) => x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2])
			),
			dumped,
		}
	}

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

	const runs = await Promise.all([
		tlc({
			name: 'full',
			invariants: [
				...spec.typeInvariants,
				...meta.invariants.map((i) => i.name),
			],
		}),
		tlc({ name: 'noUntested', off: ['untested'] }),
		tlc({ name: 'noApp', off: ['tested', 'untested'] }),
		tlc({ name: 'noDb', off: ['db'] }),
		tlc({ name: 'nothing', off: ['db', 'tested', 'untested'] }),
		tlc({ name: 'universe', init: 'Universe /\\ DBOk' }),
		// What the database alone allows: the app's own guards do not apply to a direct request.
		tlc({
			name: 'universeDb',
			off: ['tested', 'untested'],
			init: 'Universe /\\ DBOk',
		}),
		...meta.constraints.map((c) =>
			tlc({
				name: `viol-${c.name}`,
				init: `Universe /\\ ~${c.name}`,
				next: 'Frozen',
			})
		),
		...meta.invariants.map((i) =>
			tlc({
				name: `bad-${i.name}`,
				init: `Universe /\\ ~${i.name}`,
				next: 'Frozen',
			})
		),
	])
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
					`TLC labelled a step ${act}, which is not one of the actions Next names`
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
		tlc: {
			checker: `TLC from Apalache ${APALACHE.version}`,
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
		// What specHash gave before edges were sorted and de-duplicated, so that
		// fold can still match database results recorded then.
		legacySpec: specHash({
			dims: meta.dims,
			universeDbEdges: flat(byName.universeDb.graph.dumped),
		}),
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
		`${meta.title}: ${total} states, ${reach('full').size} reachable (${data.tlc.checker}, ${runs.length} runs)`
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
