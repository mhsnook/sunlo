// Rebuilds every graph `atlas check friends` makes, from friends.spock, and
// diffs them against atlas/.out/friends.model.json. Run `atlas check friends`
// first, then: SPOCK=path/to/spock node compare.ts [spec]

import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

type Edge = [number, number, number]
type Graph = { states: Set<number>; edges: Array<Edge> }
type AtlasModel = {
	total: number
	init: number
	dims: Array<{ name: string; values: Array<string> }>
	actions: Array<{ name: string }>
	graphs: Record<string, Array<number>>
	universeEdges: Array<number>
	universeDbEdges: Array<number>
	invViol: Array<number>
	invariants: Array<{ holds: boolean }>
	checker: { runs: Array<{ name: string; distinct: number }> }
}
type SpockState = Record<string, string>

const spockBin = process.env.SPOCK ?? 'spock'
const specPath = process.argv[2] ?? join(import.meta.dirname, 'friends.spock')
const atlas: AtlasModel = JSON.parse(
	readFileSync(
		join(import.meta.dirname, '../../.out/friends.model.json'),
		'utf8'
	)
)

const fieldOf: Record<string, string> = {
	yesA: 'yes_a',
	yesB: 'yes_b',
	kindA: 'kind_a',
	kindB: 'kind_b',
}
const variantOf: Record<string, string> = {
	no: 'No',
	yes: 'Yes',
	guest: 'Guest',
	member: 'Member',
}
const actionOf: Record<string, string> = {
	SignUpA: 'sign_up_a',
	SignUpB: 'sign_up_b',
	YesA: 'yes_a',
	YesB: 'yes_b',
	NoA: 'no_a',
	NoB: 'no_b',
}
const atlasActions = atlas.actions.map((a) => a.name)

// The same mixed-radix numbering as packages/state-atlas/lib/lattice.ts.
const radix = atlas.dims.map((d) => d.values.length)
const stride = radix.map((_, i) =>
	radix.slice(i + 1).reduce((a, b) => a * b, 1)
)
const decode = (n: number): SpockState =>
	Object.fromEntries(
		atlas.dims.map((d, i) => [
			fieldOf[d.name],
			variantOf[d.values[Math.floor(n / stride[i]) % radix[i]]],
		])
	)
const encode = (st: SpockState) =>
	atlas.dims.reduce((acc, d, i) => {
		const v = d.values.findIndex((x) => variantOf[x] === st[fieldOf[d.name]])
		if (v < 0) throw new Error(`unknown value in ${JSON.stringify(st)}`)
		return acc + v * stride[i]
	}, 0)

let traceCalls = 0
const trace = (model: string, lines: Array<object>, json = true) => {
	traceCalls++
	const args = ['trace', specPath, '-', '--model', model]
	return spawnSync(spockBin, json ? [...args, '--json'] : args, {
		input: lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
		encoding: 'utf8',
	})
}

/** The next state, or -1 where the action is not enabled (exit 14). */
function step(model: string, from: number, action: string) {
	const r = trace(model, [
		{ state: decode(from) },
		{ action: actionOf[action] },
	])
	if (r.status === 14) return -1
	if (r.status !== 0)
		throw new Error(
			`${model} ${action} from ${from}: exit ${r.status}\n${r.stdout}${r.stderr}`
		)
	return encode(JSON.parse(r.stdout).behavior[1].state)
}

// One table per set of defenses switched off, as LAYERS in explore.ts.
const tableModel = {
	full: 'table_full',
	noUntested: 'table_no_untested',
	noApp: 'table_no_app',
	noDb: 'table_no_db',
	nothing: 'table_nothing',
}
type Layer = keyof typeof tableModel
const tables = Object.fromEntries(
	Object.entries(tableModel).map(([layer, model]) => [
		layer,
		atlasActions.map((a) =>
			Array.from({ length: atlas.total }, (_, s) => step(model, s, a))
		),
	])
) as Record<Layer, Array<Array<number>>>

const byEdge = (x: Edge, y: Edge) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]

/** The same breadth-first walk as explore.ts: a step to the same state is not an edge. */
function walk(layer: Layer, starts: Array<number>): Graph {
	const states = new Set(starts)
	const queue = [...starts]
	const edges: Array<Edge> = []
	for (let h = 0; h < queue.length; h++) {
		const from = queue[h]
		atlasActions.forEach((_, i) => {
			const to = tables[layer][i][from]
			if (to < 0) return
			if (to !== from) edges.push([from, to, i])
			if (!states.has(to)) {
				states.add(to)
				queue.push(to)
			}
		})
	}
	return { states, edges: edges.toSorted(byEdge) }
}
const triples = (flat: Array<number>) =>
	Array.from(
		{ length: flat.length / 3 },
		(_, i) => flat.slice(i * 3, i * 3 + 3) as Edge
	).toSorted(byEdge)
const edgeName = (e: Edge) => `${e[0]}-${atlasActions[e[2]]}->${e[1]}`

const everyState = [...Array(atlas.total).keys()]
const runs: Record<string, [Graph, Array<number>, string]> = {
	full: [walk('full', [atlas.init]), atlas.graphs.full, 'full'],
	noUntested: [
		walk('noUntested', [atlas.init]),
		atlas.graphs.noUntested,
		'no_untested',
	],
	noApp: [walk('noApp', [atlas.init]), atlas.graphs.noApp, 'no_app'],
	noDb: [walk('noDb', [atlas.init]), atlas.graphs.noDb, 'no_db'],
	nothing: [walk('nothing', [atlas.init]), atlas.graphs.nothing, 'nothing'],
	universe: [walk('full', everyState), atlas.universeEdges, 'universe'],
	universeDb: [walk('noApp', everyState), atlas.universeDbEdges, 'universe_db'],
}

const checked = Object.fromEntries(
	execFileSync(spockBin, ['check', specPath, '--json', '--no-cache'], {
		encoding: 'utf8',
	})
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line))
		.map((report) => [report.model, report])
)

let differences = 0
for (const [name, [mine, atlasFlat, checkModel]] of Object.entries(runs)) {
	const theirs = new Set(triples(atlasFlat).map(edgeName))
	const ours = new Set(mine.edges.map(edgeName))
	const onlyAtlas = [...theirs].filter((k) => !ours.has(k))
	const onlySpock = [...ours].filter((k) => !theirs.has(k))
	const atlasDistinct = atlas.checker.runs.find(
		(r) => r.name === name
	)!.distinct
	const spockDistinct = checked[checkModel].distinct
	const same =
		!onlyAtlas.length &&
		!onlySpock.length &&
		atlasDistinct === mine.states.size &&
		spockDistinct === atlasDistinct
	if (!same) differences++
	console.log(
		`${same ? 'same' : 'DIFF'}  ${name.padEnd(11)} atlas ${atlasDistinct} states ${theirs.size} edges · spock walk ${mine.states.size} states ${ours.size} edges · spock check ${spockDistinct} distinct`
	)
	if (onlyAtlas.length)
		console.log(`      only in atlas: ${onlyAtlas.join(' ')}`)
	if (onlySpock.length)
		console.log(`      only in spock: ${onlySpock.join(' ')}`)
}

// A one-line trace exits 12 on a state that breaks the invariant.
const broken = everyState.map((s) => {
	const r = trace('invariant_probe', [{ state: decode(s) }], false)
	if (r.status !== 0 && r.status !== 12)
		throw new Error(`probe ${s}: exit ${r.status}\n${r.stderr}`)
	return r.status === 12 ? 1 : 0
})
const sameBroken = broken.join('') === atlas.invViol.join('')
const fullHolds = checked.full.outcome.kind === 'ok'
const sameHolds = fullHolds === atlas.invariants[0].holds
if (!sameBroken) differences++
if (!sameHolds) differences++
console.log(
	`${sameBroken ? 'same' : 'DIFF'}  GuestsStaySilent broken at  atlas ${atlas.invViol.join('')} · spock ${broken.join('')}`
)
console.log(
	`${sameHolds ? 'same' : 'DIFF'}  GuestsStaySilent holds on full: atlas ${atlas.invariants[0].holds} · spock ${fullHolds}`
)
console.log(`\n${traceCalls} spock trace calls, ${differences} differences`)
process.exit(differences ? 1 : 0)
