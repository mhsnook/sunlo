// Runs TLC over a feature's spec with each defense switched off in turn, then
// attributes every state in the full lattice to whatever keeps it out.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Meta } from './types.ts'

const run = promisify(execFile)

const TLC = {
	version: '1.8.0',
	sha256: '05d7411488abe0abaa2a9f6c8cbb2a1cfa5003e25775b3b8e4c80999bb32f63e',
}

/** The TLC jar: ATLAS_TLC_JAR if set, else a copy downloaded once into node_modules/.cache and checked against a pinned hash. */
async function tlcJar() {
	if (process.env.ATLAS_TLC_JAR) return process.env.ATLAS_TLC_JAR
	const jar = join(
		process.cwd(),
		'node_modules',
		'.cache',
		'tla2tools',
		`tla2tools-${TLC.version}.jar`
	)
	if (!existsSync(jar)) {
		await mkdir(join(jar, '..'), { recursive: true })
		// curl, not fetch: it follows the proxy settings a CI box or sandbox already has
		await run('curl', [
			'-fsSL',
			'-o',
			`${jar}.part`,
			`https://github.com/tlaplus/tlaplus/releases/download/v${TLC.version}/tla2tools.jar`,
		])
		await rename(`${jar}.part`, jar)
	}
	const hash = createHash('sha256')
		.update(await readFile(jar))
		.digest('hex')
	if (hash !== TLC.sha256)
		throw new Error(`${jar} is not TLC ${TLC.version}: delete it and run again`)
	return jar
}

type Graph = { states: Set<number>; edges: [number, number, string][] }

export async function check(
	name: string,
	featureDir: string,
	outDir: string,
	log = console.log
) {
	const work = join(outDir, 'tlc', name)
	const jar = await tlcJar()
	await run('java', ['-version']).catch(() => {
		throw new Error(
			'atlas check runs the TLC model checker, which needs Java 11 or newer on the PATH'
		)
	})
	const meta: Meta = JSON.parse(
		await readFile(join(featureDir, 'meta.json'), 'utf8')
	)
	const specText = await readFile(
		join(featureDir, `${meta.module}.tla`),
		'utf8'
	)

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

	async function tlc(spec: RunSpec) {
		const dir = join(work, spec.name)
		await rm(dir, { recursive: true, force: true })
		await mkdir(dir, { recursive: true })
		await writeFile(join(dir, `${meta.module}.tla`), specText)
		await writeFile(
			join(dir, 'Probe.tla'),
			[
				'---- MODULE Probe ----',
				`EXTENDS ${meta.module}`,
				`ProbeInit == ${spec.init ?? 'Init'}`,
				`ProbeNext == ${spec.next ?? 'Next'}`,
				'====',
			].join('\n')
		)
		const off = (spec.off ?? []).map((s) => `"${s}"`).join(', ')
		await writeFile(
			join(dir, 'Probe.cfg'),
			[
				`CONSTANT Off = {${off}}`,
				'INIT ProbeInit',
				'NEXT ProbeNext',
				...(spec.invariants ?? []).map((i) => `INVARIANT ${i}`),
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
		// TLC exits non-zero when an invariant fails; that is a result, not an error.
		const out = await run('java', args, { cwd: dir, maxBuffer: 1 << 28 }).then(
			(r) => r.stdout,
			(e) => {
				if (
					typeof e.stdout !== 'string' ||
					!e.stdout.includes('distinct states found')
				)
					throw e
				return e.stdout as string
			}
		)
		const distinct = Number(/(\d+) distinct states found/.exec(out)?.[1])
		const version = /TLC2 Version (\S+)/.exec(out)?.[1] ?? 'unknown'
		const violated = [...out.matchAll(/Invariant (\w+) is violated/g)].map(
			(m) => m[1]
		)
		const graph = parseDot(await readFile(join(dir, 'graph.dot'), 'utf8'))
		if (graph.states.size !== distinct)
			throw new Error(
				`${spec.name}: parsed ${graph.states.size} states, TLC reports ${distinct}`
			)
		return {
			name: spec.name,
			graph,
			distinct,
			version,
			violated: [...new Set(violated)],
			ms: Date.now() - started,
		}
	}

	function parseDot(dot: string): Graph {
		const byId = new Map<string, number>()
		const edges: [string, string, string][] = []
		for (const line of dot.split('\n')) {
			const edge = /^(-?\d+) -> (-?\d+) \[label="(\w+)"/.exec(line)
			if (edge) {
				edges.push([edge[1], edge[2], edge[3]])
				continue
			}
			const node = /^(-?\d+) \[label="((?:[^"\\]|\\.)*)"/.exec(line)
			if (node) {
				const assign: Record<string, string> = {}
				for (const m of node[2].matchAll(/(\w+) = (?:\\"(\w+)\\"|(-?\d+))/g))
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
		return {
			states: new Set(byId.values()),
			edges: edges
				.map(
					([a, b, act]) =>
						[resolve(a), resolve(b), act] as [number, number, string]
				)
				.filter(([a, b]) => a !== b),
		}
	}

	// ---- guards, read out of the spec --------------------------------------

	const actionNames = /^Next ==([\s\S]*?)^-{4,}/m
		.exec(specText)![1]
		.match(/\w+/g)!

	const kindOf: Record<string, string> = {
		Db: 'db',
		Tested: 'tested',
		Untested: 'untested',
	}
	const actions = actionNames.map((name) => {
		const body =
			new RegExp(`^${name} ==\\n([\\s\\S]*?)\\n\\n`, 'm').exec(specText)?.[1] ??
			''
		// A guard's description is its trailing spec comment, or failing that its meta entry.
		const guards = [
			...body.matchAll(/\/\\ (Db|Tested|Untested)\((.*)\)(?:\s*\\\* (.*))?$/gm),
		].map((m) => {
			const kind = kindOf[m[1]]
			const extra =
				meta.guards[`${name}/${kind}`] ??
				(m[3] ? { says: m[3], evidence: '' } : null)
			if (!extra) throw new Error(`no description for guard ${name}/${kind}`)
			return Object.assign(
				{
					kind,
					tla: m[2],
				},
				extra
			)
		})
		return { name, guards }
	})

	// ---- the runs -----------------------------------------------------------

	const frozen = 'UNCHANGED vars'
	const runs = await Promise.all([
		tlc({
			name: 'full',
			invariants: ['TypeOK', ...meta.invariants.map((i) => i.name)],
		}),
		tlc({ name: 'noUntested', off: ['untested'] }),
		tlc({ name: 'noApp', off: ['tested', 'untested'] }),
		tlc({ name: 'noDb', off: ['db'] }),
		tlc({ name: 'nothing', off: ['db', 'tested', 'untested'] }),
		tlc({ name: 'universe', init: 'TypeOK /\\ DBOk' }),
		// What the database alone allows: the app's own guards do not apply to a direct request.
		tlc({
			name: 'universeDb',
			off: ['tested', 'untested'],
			init: 'TypeOK /\\ DBOk',
		}),
		...meta.constraints.map((c) =>
			tlc({
				name: `viol-${c.name}`,
				init: `TypeOK /\\ ~${c.name}`,
				next: frozen,
			})
		),
		...meta.invariants.map((i) =>
			tlc({
				name: `bad-${i.name}`,
				init: `TypeOK /\\ ~${i.name}`,
				next: frozen,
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
	const flat = (g: Graph) =>
		g.edges.flatMap(([a, b, act]) => [a, b, actionIndex.get(act)!])

	const data = {
		title: meta.title,
		source: meta.source ?? null,
		view: (meta as { view?: unknown }).view ?? null,
		note: (meta as { note?: unknown }).note ?? null,
		replaces: meta.replaces ?? null,
		label: meta.label ?? null,
		module: meta.module,
		tlc: {
			version: byName.full.version,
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
		actions: actions.map((a, i) => ({ ...a, ...touches[i] })),
		factors,
		factorisationHolds,
		universe: uni.states.size,
		deadActions,
		universeEdges: flat(uni),
		universeDbEdges: flat(byName.universeDb.graph),
		graphs: {
			full: flat(byName.full.graph),
			noUntested: flat(byName.noUntested.graph),
			noApp: flat(byName.noApp.graph),
			noDb: flat(byName.noDb.graph),
			nothing: flat(byName.nothing.graph),
		},
	}

	await mkdir(outDir, { recursive: true })
	await writeFile(join(outDir, `${name}.model.json`), JSON.stringify(data))

	log(
		`${meta.title}: ${total} states, ${reach('full').size} reachable (TLC ${data.tlc.version}, ${runs.length} runs)`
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
