// Compares the Spock graphs with the Quint atlas's graphs for the same
// feature. It reads only the atlas's output file, so the two tools stay
// independent: a difference means one of the two specs, or one of the two
// checkers, is wrong.
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { FeatureGraph } from './graph.ts'

type Dims = Array<{ name: string; values: Array<string> }>

type AtlasModel = {
	dims: Dims
	actions: Array<{ name: string }>
	graphs: Record<string, Array<number>>
	universeEdges: Array<number>
	universeDbEdges: Array<number>
}

const atlasGraphs: Array<[string, (m: AtlasModel) => Array<number>]> = [
	['full', (m) => m.graphs.full],
	['no_untested', (m) => m.graphs.noUntested],
	['no_app', (m) => m.graphs.noApp],
	['no_db', (m) => m.graphs.noDb],
	['nothing', (m) => m.graphs.nothing],
	['universe', (m) => m.universeEdges],
	['universe_db', (m) => m.universeDbEdges],
]

const snakeCase = (name: string) =>
	name.replace(/(?<!^)(?=[A-Z])/g, '_').toLowerCase()

// Name a state by its field values, so the two numberings need not agree.
function stateName(
	dims: Dims,
	n: number,
	field: (name: string) => string,
	value: (v: string) => string
) {
	let rest = n
	const parts: Array<string> = []
	for (let i = dims.length - 1; i >= 0; i--) {
		const { name, values } = dims[i]
		parts.unshift(`${field(name)}=${value(values[rest % values.length])}`)
		rest = Math.floor(rest / values.length)
	}
	return parts.join(',')
}

function labelled(
	flat: Array<number>,
	state: (n: number) => string,
	action: (i: number) => string
) {
	const edges = new Set<string>()
	for (let i = 0; i < flat.length; i += 3)
		edges.add(
			`${state(flat[i])} -${action(flat[i + 2])}-> ${state(flat[i + 1])}`
		)
	return edges
}

export async function cross(mine: FeatureGraph, atlasModelPath: string) {
	if (!existsSync(atlasModelPath))
		return [`no ${atlasModelPath}: run \`pnpm atlas check\` first`]
	const atlas = JSON.parse(await readFile(atlasModelPath, 'utf8')) as AtlasModel

	const atlasState = (n: number) =>
		stateName(atlas.dims, n, snakeCase, (v) => v)
	const spockState = (n: number) =>
		stateName(
			mine.dims,
			n,
			(name) => name,
			(v) => v.toLowerCase()
		)

	const differences: Array<string> = []
	for (const [model, pick] of atlasGraphs) {
		if (!mine.models[model]) {
			differences.push(`${model}: the Spock spec has no such model`)
			continue
		}
		const theirs = labelled(pick(atlas), atlasState, (i) =>
			snakeCase(atlas.actions[i].name)
		)
		const ours = labelled(
			mine.models[model].edges,
			spockState,
			(i) => mine.actions[i]
		)
		const onlyAtlas = [...theirs].filter((e) => !ours.has(e))
		const onlySpock = [...ours].filter((e) => !theirs.has(e))
		for (const e of onlyAtlas.slice(0, 5))
			differences.push(`${model}: only the atlas has ${e}`)
		for (const e of onlySpock.slice(0, 5))
			differences.push(`${model}: only Spock has ${e}`)
		if (onlyAtlas.length + onlySpock.length > 10)
			differences.push(
				`${model}: ${onlyAtlas.length} edges only in the atlas, ${onlySpock.length} only in Spock`
			)
	}
	return differences
}
