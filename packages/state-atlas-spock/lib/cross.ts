// Compares the Spock graphs with the Quint atlas's for the same feature. It
// reads only the atlas's output file, so the two tools stay independent: a
// difference means one of the two specs, or one of the two checkers, is wrong.
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { FeatureGraph } from './graph.ts'
import { lattice, type Dim } from './spec.ts'

type AtlasModel = {
	dims: Array<{ name: string; values: Array<string> }>
	actions: Array<{ name: string }>
	invariants: Array<{ name: string }>
	init: number
	invViol: Array<number>
	dbViol: Array<number | boolean>
	graphs: Record<string, Array<number>>
	universeEdges: Array<number>
	universeDbEdges: Array<number>
}

// One key for a name on either side: yesA, yes_a and YesA all become yesa.
const key = (name: string) => name.replaceAll('_', '').toLowerCase()

// Name each state by its field values, so the two numberings need not agree.
function stateNames(dims: Array<Dim>) {
	const { total, literals } = lattice(dims)
	return Array.from({ length: total }, (_, n) =>
		literals(n)
			.map((value, i) => `${key(dims[i].name)}=${key(value)}`)
			.join(',')
	)
}

function edgeNames(
	flat: Array<number>,
	names: Array<string>,
	actions: Array<string>
) {
	const edges = new Set<string>()
	for (let i = 0; i < flat.length; i += 3)
		edges.add(
			`${names[flat[i]]} -${actions[flat[i + 2]]}-> ${names[flat[i + 1]]}`
		)
	return edges
}

export async function cross(mine: FeatureGraph, atlasModelPath: string) {
	if (!existsSync(atlasModelPath))
		return [`no ${atlasModelPath}: run \`pnpm atlas check\` first`]
	const atlas = JSON.parse(await readFile(atlasModelPath, 'utf8')) as AtlasModel
	const theirNames = stateNames(atlas.dims.map((d) => ({ ...d, kind: 'enum' })))
	const ourNames = stateNames(mine.dims)
	const differences: Array<string> = []
	const compare = (what: string, theirs: Set<string>, ours: Set<string>) => {
		const onlyAtlas = [...theirs].filter((e) => !ours.has(e))
		const onlySpock = [...ours].filter((e) => !theirs.has(e))
		for (const e of onlyAtlas.slice(0, 5))
			differences.push(`${what}: only the atlas has ${e}`)
		for (const e of onlySpock.slice(0, 5))
			differences.push(`${what}: only Spock has ${e}`)
		if (onlyAtlas.length + onlySpock.length > 10)
			differences.push(
				`${what}: ${onlyAtlas.length} only in the atlas, ${onlySpock.length} only in Spock`
			)
	}

	const theirLegal = theirNames.filter((_, n) => !atlas.dbViol[n])
	if (mine.legal) {
		const ourLegal = mine.legal
		compare(
			'db_ok',
			new Set(theirLegal),
			new Set(ourNames.filter((_, n) => ourLegal[n]))
		)
	}
	const ourInvariants = new Set(mine.invariants.map(key))
	for (const { name } of atlas.invariants)
		if (!ourInvariants.has(key(name)))
			differences.push(`${name}: no Spock model checks it`)
	for (const [bit, fn] of mine.invariants.entries()) {
		const theirBit = atlas.invariants.findIndex((i) => key(i.name) === key(fn))
		if (theirBit < 0) {
			differences.push(`${fn}: the atlas has no such invariant`)
			continue
		}
		compare(
			`${fn} breaks in`,
			new Set(theirNames.filter((_, n) => atlas.invViol[n] & (1 << theirBit))),
			new Set(ourNames.filter((_, n) => mine.broken[n] & (1 << bit)))
		)
	}

	const theirActions = atlas.actions.map((a) => key(a.name))
	const ourActions = mine.actions.map(key)
	const theirInit = [theirNames[atlas.init]]
	const atlasGraphs: Array<[string, Array<number>, Array<string>]> = [
		['full', atlas.graphs.full, theirInit],
		['no_untested', atlas.graphs.noUntested, theirInit],
		['no_app', atlas.graphs.noApp, theirInit],
		['no_db', atlas.graphs.noDb, theirInit],
		['nothing', atlas.graphs.nothing, theirInit],
		['universe', atlas.universeEdges, theirLegal],
		['universe_db', atlas.universeDbEdges, theirLegal],
	]
	for (const [model, flat, init] of atlasGraphs) {
		const ours = mine.models[model]
		if (!ours) {
			differences.push(`${model}: the Spock spec has no such model`)
			continue
		}
		const reached = new Set(init)
		for (let i = 0; i < flat.length; i += 3) {
			reached.add(theirNames[flat[i]])
			reached.add(theirNames[flat[i + 1]])
		}
		compare(
			`${model} starts`,
			new Set(init),
			new Set(ours.init.map((n) => ourNames[n]))
		)
		compare(
			`${model} reaches`,
			reached,
			new Set(ours.reached.map((n) => ourNames[n]))
		)
		compare(
			model,
			edgeNames(flat, theirNames, theirActions),
			edgeNames(ours.edges, ourNames, ourActions)
		)
	}
	return differences
}
