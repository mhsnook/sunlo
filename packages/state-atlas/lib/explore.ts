// Builds every graph `check` reads by taking each action from each state of
// the lattice, once for each set of defenses switched off, and searching the
// resulting tables. A spec's actions each give at most one next state (see
// `choice` in quint.ts), so the tables hold everything a model checker would
// find.

import { lattice } from './lattice.ts'
import { stepper, type Stepper, type Values } from './quint.ts'
import type { Spec } from './spec.ts'
import type { Meta } from './types.ts'

export type Graph = {
	states: Set<number>
	/** Distinct steps, sorted by source, target, then action name. */
	edges: Array<[number, number, string]>
}

export type Run = {
	name: string
	graph: Graph
	distinct: number
	/** The invariants broken in a state of the graph; checked on `full` only. */
	violated: Array<string>
	ms: number
}

/** The defenses each run from the starting state switches off. */
export const LAYERS = {
	full: [],
	noUntested: ['untested'],
	noApp: ['tested', 'untested'],
	noDb: ['db'],
	nothing: ['db', 'tested', 'untested'],
} as const satisfies Record<string, ReadonlyArray<string>>
type Layer = keyof typeof LAYERS

/** A table entry for an action whose evaluation failed from that state. */
const FAILED = -2
const failureKey = (layer: Layer, action: number, from: number) =>
	`${layer}/${action}/${from}`

const runOf = (
	name: string,
	graph: Graph,
	ms: number,
	violated: Array<string> = []
): Run => ({
	name,
	graph,
	distinct: graph.states.size,
	violated,
	ms,
})

/** `workDir` holds the wrapper modules that set `Off`. */
export async function explore(
	spec: Spec,
	meta: Meta,
	workDir: string
): Promise<Array<Run>> {
	const { total, decode, encode } = lattice(meta.dims)
	const names = spec.actions.map((a) => a.name)
	const at = (st: Values, what: () => string) => {
		try {
			return encode(st)
		} catch (e) {
			throw new Error(
				`${spec.path}: ${what()} gives ${JSON.stringify(st)}: ${(e as Error).message}`,
				{ cause: e }
			)
		}
	}

	// tables[layer][action][state] is the next state, -1 where the action is not
	// enabled, or FAILED where evaluating it failed. A failure counts only if a
	// search reaches that state, as TLC never evaluates a state it does not reach.
	const tables = {} as Record<Layer, Array<Int32Array>>
	const failures = new Map<string, Error>()
	const ms = {} as Record<Layer, number>
	let full: Stepper | null = null
	for (const [layer, off] of Object.entries(LAYERS) as Array<
		[Layer, ReadonlyArray<string>]
	>) {
		const started = Date.now()
		const s = await stepper(
			spec.path,
			spec.module,
			spec.state,
			[...off],
			names,
			workDir
		)
		full ??= s
		tables[layer] = names.map((action, i) => {
			const to = new Int32Array(total).fill(-1)
			for (let from = 0; from < total; from++) {
				try {
					const next = s.step(action, decode(from))
					if (next)
						to[from] = at(
							next,
							() => `${action} from ${JSON.stringify(decode(from))}`
						)
				} catch (e) {
					to[from] = FAILED
					failures.set(failureKey(layer, i, from), e as Error)
				}
			}
			return to
		})
		ms[layer] = Date.now() - started
	}

	const initValues = full!.init()
	const init = at(initValues, () => 'Init')
	if (init !== encode(meta.init))
		throw new Error(
			`${spec.path}: Init gives ${JSON.stringify(initValues)}, but meta.json's init is ${JSON.stringify(meta.init)}`
		)

	const started = Date.now()
	const truth = (name: string) =>
		Uint8Array.from({ length: total }, (_, s) =>
			full!.holds(name, decode(s)) ? 1 : 0
		)
	const dbOk = truth('DBOk')
	const constraints = meta.constraints.map((c) => ({
		name: c.name,
		ok: truth(c.name),
	}))
	const invariants = meta.invariants.map((i) => ({
		name: i.name,
		ok: truth(i.name),
	}))
	const predicateMs = Date.now() - started

	/** Every state reachable from `starts`, and every step between them, as TLC explores INIT and NEXT. */
	const walk = (layer: Layer, starts: Array<number>): Graph => {
		const states = new Set(starts)
		const queue = [...starts]
		const edges: Graph['edges'] = []
		for (let h = 0; h < queue.length; h++) {
			const from = queue[h]
			names.forEach((action, i) => {
				const to = tables[layer][i][from]
				if (to === FAILED) throw failures.get(failureKey(layer, i, from))!
				if (to < 0) return
				if (to !== from) edges.push([from, to, action])
				if (!states.has(to)) {
					states.add(to)
					queue.push(to)
				}
			})
		}
		edges.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]))
		return { states, edges }
	}
	const timed = (layer: Layer, starts: Array<number>) => {
		const started = Date.now()
		const graph = walk(layer, starts)
		return { graph, ms: Date.now() - started }
	}

	const legal = [...Array(total).keys()].filter((s) => dbOk[s])
	const failing = (ok: Uint8Array): Graph => ({
		states: new Set([...Array(total).keys()].filter((s) => !ok[s])),
		edges: [],
	})
	const runs: Array<Run> = []
	for (const layer of Object.keys(LAYERS) as Array<Layer>) {
		const { graph, ms: walkMs } = timed(layer, [init])
		const violated =
			layer === 'full'
				? invariants
						.filter((i) => [...graph.states].some((s) => !i.ok[s]))
						.map((i) => i.name)
				: []
		runs.push(runOf(layer, graph, ms[layer] + walkMs, violated))
	}
	const universe = timed('full', legal)
	runs.push(runOf('universe', universe.graph, universe.ms))
	const universeDb = timed('noApp', legal)
	runs.push(runOf('universeDb', universeDb.graph, universeDb.ms))
	for (const c of constraints)
		runs.push(runOf(`viol-${c.name}`, failing(c.ok), predicateMs))
	for (const i of invariants)
		runs.push(runOf(`bad-${i.name}`, failing(i.ok), predicateMs))
	return runs
}
