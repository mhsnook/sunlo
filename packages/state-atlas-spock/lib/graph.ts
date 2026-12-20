// Reads every model's transition graph through `spock mcp`: one session per
// model for its starting states, then one per state for the steps a model
// takes from there, and one per lattice state for the state functions.
import { writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { inBatches, startMcp, type SpockMcp } from './mcp.ts'
import {
	lattice,
	probeAction,
	probeModel,
	readSpec,
	startModel,
	sweepModel,
	sweepSource,
	type Dim,
	type StateValue,
} from './spec.ts'
import { spockBin, spockVersion } from './spock.ts'

export type ModelGraph = {
	init: Array<number>
	reached: Array<number>
	// Flat triples [from, to, action index], self-loops dropped, sorted.
	edges: Array<number>
}

// For each action, how many lattice states each layer alone keeps it out of.
export type Blocks = Record<
	string,
	{ untested: number; tested: number; db: number; dbAndApp: number }
>

export type FeatureGraph = {
	feature: string
	spec: string
	spock: string
	dims: Array<Dim>
	actions: Array<string>
	invariants: Array<string>
	total: number
	// Per state, bit i set when invariants[i] is false there.
	broken: Array<number>
	// Per state, whether db_ok holds; null when the spec has no db_ok.
	legal: Array<boolean> | null
	models: Record<string, ModelGraph>
	blocks: Blocks | null
	missingLayers: Array<string>
}

type Table = Array<Array<[number, number]>>

const layerModels = ['full', 'no_untested', 'no_app', 'no_db', 'nothing']
// One spock mcp process runs about 4 calls at once, and the spockd daemon
// behind them all holds at most 128 open sessions.
const mcpProcesses = 4
const statesInFlight = 96

export async function graph(
	feature: string,
	specPath: string,
	root: string,
	out: string
): Promise<FeatureGraph> {
	const spec = await readSpec(specPath)
	const { total, decode, encode } = lattice(spec.dims)
	const probed = [...spec.invariants, ...(spec.hasDbOk ? ['db_ok'] : [])]
	const sweepSpec = join(out, `${feature}.sweep.spock`)
	await writeFile(sweepSpec, sweepSource(spec, probed))

	const actionIndex = (name: string) => {
		const index = spec.actions.indexOf(name.split('::').pop() ?? '')
		if (index < 0) throw new Error(`${feature}: unknown action ${name}`)
		return index
	}
	const tables = new Map(spec.models.map((m): [string, Table] => [m, []]))
	const starts = new Map<string, Array<number>>()
	const holding: Array<Set<string>> = []
	const states = [...Array(total).keys()]
	// The layer tables cover every state, for the universe graphs and the
	// blocks. Other models only need the states they reach.
	const swept = spec.models.filter((m) => layerModels.includes(m))
	const pool = await Promise.all(
		Array.from({ length: mcpProcesses }, () => startMcp(spockBin(), root))
	)
	const fillRow = async (model: string, n: number) => {
		const steps = await stepsFrom(
			pool[n % pool.length],
			sweepSpec,
			sweepModel(model),
			decode(n)
		)
		if (!steps) throw new Error(`${sweepModel(model)} refused state ${n}`)
		tables.get(model)![n] = steps.map((s) => [
			encode(s.next_state),
			actionIndex(s.action),
		])
	}
	try {
		for (const model of spec.models) {
			const init = await stepsFrom(pool[0], sweepSpec, startModel(model))
			starts.set(
				model,
				[...new Set(init!.map((s) => encode(s.next_state)))].toSorted(
					(a, b) => a - b
				)
			)
		}
		await inBatches(states, statesInFlight, async (n) => {
			for (const model of swept) await fillRow(model, n)
			const probes = probed.length
				? await stepsFrom(
						pool[n % pool.length],
						sweepSpec,
						probeModel,
						decode(n)
					)
				: []
			holding[n] = new Set(
				probed.filter((fn) =>
					probes?.some((s) => s.action.endsWith(`::${probeAction(fn)}`))
				)
			)
		})
		for (const model of spec.models.filter((m) => !swept.includes(m))) {
			const table = tables.get(model)!
			let frontier = starts.get(model)!
			while (frontier.length) {
				await inBatches(frontier, statesInFlight, (n) => fillRow(model, n))
				frontier = [
					...new Set(frontier.flatMap((n) => table[n].map(([to]) => to))),
				].filter((n) => !table[n])
			}
		}
	} finally {
		for (const mcp of pool) mcp.close()
	}

	const legal = spec.hasDbOk ? states.map((n) => holding[n].has('db_ok')) : null
	const models: Record<string, ModelGraph> = {}
	for (const m of spec.models) models[m] = walk(tables.get(m)!, starts.get(m)!)
	// The universe graphs start from every state the database allows.
	const legalStates = legal ? states.filter((n) => legal[n]) : states
	for (const [name, layer] of [
		['universe', 'full'],
		['universe_db', 'no_app'],
	])
		if (tables.has(layer)) models[name] = walk(tables.get(layer)!, legalStates)

	const missingLayers = layerModels.filter((m) => !tables.has(m))
	return {
		feature,
		spec: relative(root, specPath),
		spock: spockVersion,
		dims: spec.dims,
		actions: spec.actions,
		invariants: spec.invariants,
		total,
		broken: states.map((n) =>
			spec.invariants.reduce(
				(bits, fn, bit) => (holding[n].has(fn) ? bits : bits | (1 << bit)),
				0
			)
		),
		legal,
		models,
		blocks: missingLayers.length
			? null
			: blocksByLayer(
					layerModels.map((m) => tables.get(m)!),
					spec.actions,
					total
				),
		missingLayers,
	}
}

type Step = { action: string; next_state: StateValue }

const stepLimit = 256

// The steps the model takes from the state, or null if the model refuses to
// be in that state. Without a state, the steps from the model's starts.
async function stepsFrom(
	mcp: SpockMcp,
	spec: string,
	model: string,
	state?: StateValue
): Promise<Array<Step> | null> {
	const { session_id } = await mcp.call<{ session_id: string }>(
		'spock_session_open',
		{ spec, model }
	)
	try {
		if (state) {
			const pushed = await mcp.call<{ outcome: string }>('spock_session_push', {
				session_id,
				event_json: JSON.stringify({ state }),
			})
			if (pushed.outcome !== 'matches') return null
		}
		const { steps } = await mcp.call<{ steps: Array<Step> }>(
			'spock_session_steps',
			{ session_id, include_next_state: true, limit: stepLimit }
		)
		if (steps.length >= stepLimit)
			throw new Error(
				`${model}: ${stepLimit} or more steps from one state, more than a session lists`
			)
		return steps
	} finally {
		await mcp.call('spock_session_finish', { session_id })
	}
}

function walk(table: Table, init: Array<number>): ModelGraph {
	const seen = new Set(init)
	const queue = [...init]
	const edges: Array<[number, number, number]> = []
	for (let head = 0; head < queue.length; head++)
		for (const [to, action] of table[queue[head]]) {
			if (to === queue[head]) continue
			edges.push([queue[head], to, action])
			if (!seen.has(to)) {
				seen.add(to)
				queue.push(to)
			}
		}
	edges.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
	return {
		init,
		reached: queue.toSorted((a, b) => a - b),
		edges: edges.flat(),
	}
}

const enabled = (table: Table, from: number, action: number) =>
	table[from].some(([, a]) => a === action)

// An action the full model refuses from a state is blocked by the first
// layer whose removal lets it through: untested code, then tested code, then
// the database. If only removing both the app and the database lets it
// through, both layers block it.
function blocksByLayer(
	[full, noUntested, noApp, noDb, nothing]: Array<Table>,
	actions: Array<string>,
	total: number
): Blocks {
	const blocks: Blocks = {}
	actions.forEach((name, action) => {
		const counts = { untested: 0, tested: 0, db: 0, dbAndApp: 0 }
		for (let from = 0; from < total; from++) {
			if (enabled(full, from, action)) continue
			if (enabled(noUntested, from, action)) counts.untested++
			else if (enabled(noApp, from, action)) counts.tested++
			else if (enabled(noDb, from, action)) counts.db++
			else if (enabled(nothing, from, action)) counts.dbAndApp++
		}
		blocks[name] = counts
	})
	return blocks
}
