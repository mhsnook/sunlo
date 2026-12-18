// `atlas check --cross-check`: the same runs explore.ts makes, done by the
// TLC model checker on the spec compiled to TLA+. Needs Java 17 or newer,
// and downloads Apalache, which compiles Quint to TLA+ and carries TLC.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { APALACHE, apalacheJar, apalacheServer } from './apalache.ts'
import type { Graph, Run } from './explore.ts'
import { QUINT_VERSION, quintBin } from './quint.ts'
import type { Spec } from './spec.ts'
import type { Meta } from './types.ts'

const run = promisify(execFile)

export const TLC_CHECKER = `TLC from Apalache ${APALACHE.version}`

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

/**
 * The spec as the TLA+ module TLC runs, compiled by `quint compile` through
 * an Apalache server, or reused from `cacheDir` while the source, Quint and
 * Apalache are unchanged.
 */
async function compileToTla(file: string, cacheDir: string) {
	const cli = quintBin()
	// Only the spec's own file is in the key. A spec that imports another .qnt
	// would also need that file's text here; none does yet.
	const key = createHash('sha256')
		.update(
			JSON.stringify([
				await readFile(file, 'utf8'),
				QUINT_VERSION,
				APALACHE.version,
			])
		)
		.digest('hex')
	const cached = join(cacheDir, `${basename(file)}.tla.json`)
	const entry = existsSync(cached)
		? await readFile(cached, 'utf8').then(
				(t) => JSON.parse(t) as { key: string; tla: string },
				() => null
			)
		: null
	if (entry?.key === key) return entry.tla

	await mkdir(cacheDir, { recursive: true })
	const endpoint = await apalacheServer(cacheDir)
	const noHome = join(cacheDir, 'no-quint-home')
	await writeFile(noHome, '')
	const attempt = () =>
		run(
			process.execPath,
			[
				cli,
				'compile',
				'--target',
				'tlaplus',
				'--init',
				'Init',
				'--step',
				'Next',
				'--server-endpoint',
				endpoint,
				'--apalache-version',
				APALACHE.version,
				file,
			],
			{
				cwd: cacheDir,
				maxBuffer: 1 << 26,
				// A file where Quint expects its home folder: if it ever fails to reach
				// the server above, it cannot fall back to downloading and starting an
				// Apalache of its own.
				env: { ...process.env, QUINT_HOME: noHome },
			}
		).then(
			(r) => ({ ...r, failed: false }),
			(e: { stdout?: string; stderr?: string; message: string }) => ({
				stdout: e.stdout ?? '',
				stderr: e.stderr || e.message,
				failed: true,
			})
		)
	// A server that has only just started can miss the first request's
	// deadline, and Quint then tries to start an Apalache of its own.
	let out = await attempt()
	for (let tries = 1; out.failed && out.stderr.includes(noHome); tries++) {
		if (tries === 5)
			throw new Error(
				`quint could not reach the Apalache server at ${endpoint} to compile ${file}`
			)
		await new Promise((resolve) => setTimeout(resolve, 1000 * tries))
		out = await attempt()
	}
	if (out.failed)
		throw new Error(
			`quint could not compile ${file} to TLA+:\n${out.stderr || out.stdout}`
		)
	// Written whole and then renamed, so a run cut short leaves no half a file.
	const part = `${cached}.${process.pid}.part`
	await writeFile(part, JSON.stringify({ key, tla: out.stdout }))
	await rename(part, cached)
	return out.stdout
}

/** The runs explore.ts makes, by TLC, in `<outDir>/tlc/<name>/<run>/`. */
export async function tlcRuns(
	name: string,
	spec: Spec,
	meta: Meta,
	outDir: string
): Promise<Array<Run>> {
	const java = await javaMajor()
	if (java === null || java < 17)
		throw new Error(
			`--cross-check runs Apalache and the TLC model checker, which need Java 17 or newer on the PATH${java === null ? '' : `; this one is Java ${java}`}`
		)
	const tla = await compileToTla(spec.path, join(outDir, 'quint'))
	const jar = await apalacheJar()
	const work = join(outDir, 'tlc', name)

	const radix = meta.dims.map((d) => d.values.length)
	const stride = radix.map((_, i) =>
		radix.slice(i + 1).reduce((a, b) => a * b, 1)
	)
	const indexOf = (assign: Record<string, string>) =>
		meta.dims.reduce((idx, d, i) => {
			const v = d.values.indexOf(assign[d.name])
			if (v < 0)
				throw new Error(`TLC produced ${d.name}=${assign[d.name]}, not in meta`)
			return idx + v * stride[i]
		}, 0)
	const type = new Map(spec.state.fields.map((f) => [f.name, f.type]))
	const domain = (d: Meta['dims'][number]) =>
		`{${d.values.map((v) => (type.get(d.name) === 'int' ? v : `"${v}"`)).join(', ')}}`
	const probeDefs = [
		`Universe == ${spec.state.name} \\in [${meta.dims.map((d) => `${d.name}: ${domain(d)}`).join(', ')}]`,
		`Frozen == UNCHANGED ${spec.state.name}`,
	]

	type RunSpec = {
		name: string
		off?: Array<string>
		init?: string
		next?: string
		invariants?: Array<string>
	}

	async function tlc(probe: RunSpec): Promise<Run> {
		const dir = join(work, probe.name)
		await rm(dir, { recursive: true, force: true })
		await mkdir(dir, { recursive: true })
		await writeFile(join(dir, `${meta.module}.tla`), tla)
		await writeFile(
			join(dir, 'Probe.tla'),
			[
				'---- MODULE Probe ----',
				`EXTENDS ${meta.module}`,
				...probeDefs,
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
		const edges: Array<[string, string, string]> = []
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
		}
	}

	return Promise.all([
		tlc({ name: 'full', invariants: meta.invariants.map((i) => i.name) }),
		tlc({ name: 'noUntested', off: ['untested'] }),
		tlc({ name: 'noApp', off: ['tested', 'untested'] }),
		tlc({ name: 'noDb', off: ['db'] }),
		tlc({ name: 'nothing', off: ['db', 'tested', 'untested'] }),
		tlc({ name: 'universe', init: 'Universe /\\ DBOk' }),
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
}

const sameSet = (a: Set<number>, b: Set<number>) =>
	a.size === b.size && [...a].every((s) => b.has(s))

/** The runs on which the two checkers disagree, each with what differs. */
export function compareRuns(
	ours: Array<Run>,
	theirs: Array<Run>
): Array<string> {
	const byName = new Map(theirs.map((r) => [r.name, r]))
	const differences: Array<string> = []
	for (const r of ours) {
		const t = byName.get(r.name)
		if (!t) {
			differences.push(`${r.name}: TLC made no such run`)
			continue
		}
		const what = [
			!sameSet(r.graph.states, t.graph.states) &&
				`states (${r.graph.states.size} against TLC's ${t.graph.states.size})`,
			JSON.stringify(r.graph.edges) !== JSON.stringify(t.graph.edges) &&
				`steps (${r.graph.edges.length} against TLC's ${t.graph.edges.length})`,
			JSON.stringify(r.violated.toSorted()) !==
				JSON.stringify(t.violated.toSorted()) &&
				`broken invariants (${r.violated.join(', ') || 'none'} against TLC's ${t.violated.join(', ') || 'none'})`,
		].filter(Boolean)
		if (what.length) differences.push(`${r.name}: ${what.join(', ')}`)
	}
	const ourNames = new Set(ours.map((r) => r.name))
	for (const t of theirs)
		if (!ourNames.has(t.name))
			differences.push(`${t.name}: only TLC made this run`)
	return differences
}
