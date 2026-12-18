// Reads every model's transition graph through `spock mcp`: one session per
// lattice state asks which steps the model takes from there.
import { readFile, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { inBatches, startMcp, type SpockMcp } from './mcp.ts'
import {
	lattice,
	modelNames,
	readShape,
	sweepModel,
	sweepSource,
	type Dim,
	type StateValue,
} from './shape.ts'
import { spockBin, spockVersion, typesOf } from './spock.ts'

export type ModelGraph = {
	init: Array<number>
	reached: number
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
	struct: string
	dims: Array<Dim>
	actions: Array<string>
	total: number
	models: Record<string, ModelGraph>
	blocks: Blocks | null
}

const layerModels = ['full', 'no_untested', 'no_app', 'no_db', 'nothing']
const sessionsInFlight = 32

export async function graph(
	feature: string,
	spec: string,
	root: string,
	out: string
): Promise<FeatureGraph> {
	const source = await readFile(spec, 'utf8')
	const models = modelNames(source)
	const shape = readShape(typesOf(spec, models[0]))
	const { total, decode, encode } = lattice(shape)
	const sweepSpec = join(out, `${feature}.sweep.spock`)
	await writeFile(sweepSpec, sweepSource(source, shape, models))

	const actionIndex = (name: string) => {
		const index = shape.actions.indexOf(name.split('::').pop() ?? name)
		if (index < 0) throw new Error(`${feature}: unknown action ${name}`)
		return index
	}
	const mcp = await startMcp(spockBin(), root)
	const states = [...Array(total).keys()]
	try {
		const result: FeatureGraph = {
			feature,
			spec: relative(root, spec),
			spock: spockVersion,
			...shape,
			total,
			models: {},
			blocks: null,
		}
		const tables: Record<string, Array<Array<[number, number]>>> = {}
		for (const model of models) {
			const table: Array<Array<[number, number]>> = []
			const init: Array<number> = []
			await inBatches(states, sessionsInFlight, async (from) => {
				const steps = await stepsFrom(mcp, sweepSpec, model, decode(from))
				table[from] = steps.map((s) => [
					encode(s.next_state),
					actionIndex(s.action),
				])
				if (await startsAt(mcp, spec, model, decode(from))) init.push(from)
			})
			tables[model] = table
			result.models[model] = walk(
				table,
				init.toSorted((a, b) => a - b)
			)
		}
		if (layerModels.every((m) => m in tables))
			result.blocks = blocksByLayer(tables, shape.actions, total)
		return result
	} finally {
		mcp.close()
	}
}

type Step = { action: string; next_state: StateValue }

async function stepsFrom(
	mcp: SpockMcp,
	sweepSpec: string,
	model: string,
	state: StateValue
) {
	const { session_id } = await mcp.call<{ session_id: string }>(
		'spock_session_open',
		{ spec: sweepSpec, model: sweepModel(model) }
	)
	const pushed = await mcp.call<{ outcome: string }>('spock_session_push', {
		session_id,
		event_json: JSON.stringify({ state }),
	})
	if (pushed.outcome !== 'matches')
		throw new Error(
			`${model}: the sweep model refused ${JSON.stringify(state)}: ${JSON.stringify(pushed)}`
		)
	const { steps } = await mcp.call<{ steps: Array<Step> }>(
		'spock_session_steps',
		{ session_id, include_next_state: true }
	)
	await mcp.call('spock_session_finish', { session_id })
	return steps
}

async function startsAt(
	mcp: SpockMcp,
	spec: string,
	model: string,
	state: StateValue
) {
	const { session_id } = await mcp.call<{ session_id: string }>(
		'spock_session_open',
		{ spec, model }
	)
	const pushed = await mcp.call<{ outcome: string }>('spock_session_push', {
		session_id,
		event_json: JSON.stringify({ state }),
	})
	await mcp.call('spock_session_finish', { session_id })
	return pushed.outcome === 'matches'
}

function walk(
	table: Array<Array<[number, number]>>,
	init: Array<number>
): ModelGraph {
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
	return { init, reached: seen.size, edges: edges.flat() }
}

// An action the full model refuses from a state is blocked by the first
// layer whose removal lets it through: untested code, then tested code, then
// the database. If only removing both the app and the database lets it
// through, both layers block it.
function blocksByLayer(
	tables: Record<string, Array<Array<[number, number]>>>,
	actions: Array<string>,
	total: number
): Blocks {
	const enabled = (model: string, from: number, action: number) =>
		tables[model][from].some(([, a]) => a === action)
	const blocks: Blocks = {}
	actions.forEach((name, action) => {
		const counts = { untested: 0, tested: 0, db: 0, dbAndApp: 0 }
		for (let from = 0; from < total; from++) {
			if (enabled('full', from, action)) continue
			if (enabled('no_untested', from, action)) counts.untested++
			else if (enabled('no_app', from, action)) counts.tested++
			else if (enabled('no_db', from, action)) counts.db++
			else if (enabled('nothing', from, action)) counts.dbAndApp++
		}
		blocks[name] = counts
	})
	return blocks
}
