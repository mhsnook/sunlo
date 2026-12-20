#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { cross } from '../lib/cross.ts'
import { graph } from '../lib/graph.ts'
import { serve } from '../lib/serve.ts'
import { checkModels, formatted, lintModels, testSpec } from '../lib/spock.ts'

const [command = 'help', ...rest] = process.argv.slice(2)
const flags = new Map(
	rest
		.filter((a) => a.startsWith('--'))
		.map((a): [string, string] => [
			a.slice(2).split('=')[0],
			a.split('=')[1] ?? '',
		])
)
const only = rest.find((a) => !a.startsWith('--'))
const dir = resolve(flags.get('dir') ?? 'atlas-spock')
const atlasOut = resolve(flags.get('atlas') ?? 'atlas', '.out')
const out = join(dir, '.out')
const specOf = (name: string) => join(dir, name, `${name}.spock`)

async function features() {
	if (!existsSync(dir))
		throw new Error(
			`no ${dir}: run this from a project that has an atlas-spock/ folder, or pass --dir=`
		)
	const names = (await readdir(dir, { withFileTypes: true }))
		.filter((e) => e.isDirectory() && existsSync(specOf(e.name)))
		.map((e) => e.name)
	if (!names.length)
		throw new Error(`no feature in ${dir}: a feature is <name>/<name>.spock`)
	if (only && !names.includes(only))
		throw new Error(
			`no feature "${only}" in ${dir} (found: ${names.join(', ')})`
		)
	return only ? [only] : names
}

async function graphAndSave(name: string) {
	const result = await graph(name, specOf(name), dir, out)
	await writeFile(
		join(out, `${name}.graph.json`),
		JSON.stringify(result, null, '\t') + '\n'
	)
	return result
}

// Each step returns false when its feature fails.
const steps: Record<string, (name: string) => Promise<boolean>> = {
	check: async (name) => {
		const results = checkModels(specOf(name))
		for (const r of results)
			console.log(
				`${r.passed ? 'ok  ' : 'FAIL'}  ${name} ${r.model.padEnd(24)} ${String(r.distinct).padStart(6)} states  ${r.outcome.kind}${r.outcome.name ? ` ${r.outcome.name}` : ''}${r.passed ? '' : ` (expected ${r.expected})`}`
			)
		const lintModelsByLine = Map.groupBy(
			lintModels(specOf(name)).flatMap((r) =>
				r.lints.map((lint) => ({
					model: r.model,
					line: `${lint.code ?? ''}: ${lint.message ?? JSON.stringify(lint)}`,
				}))
			),
			(l) => l.line
		)
		for (const [line, found] of lintModelsByLine)
			console.log(
				`lint  ${name} ${found.map((l) => l.model).join(', ')} ${line}`
			)
		const tidy = formatted(specOf(name))
		if (!tidy) console.log(`fmt   ${name}: run \`spock fmt ${specOf(name)}\``)
		return tidy && results.every((r) => r.passed)
	},
	graph: async (name) => {
		const result = await graphAndSave(name)
		for (const [model, g] of Object.entries(result.models))
			console.log(
				`${name} ${model.padEnd(24)} ${String(g.reached.length).padStart(6)} states reached, ${g.edges.length / 3} edges`
			)
		if (result.missingLayers.length)
			console.log(
				`${name}: no layer comparison, because the spec has no model ${result.missingLayers.join(', ')}`
			)
		for (const [action, counts] of Object.entries(result.blocks ?? {})) {
			const held = Object.entries(counts).filter(([, n]) => n > 0)
			if (held.length)
				console.log(
					`${name} ${action.padEnd(24)} blocked by ${held.map(([layer, n]) => `${layer} in ${n} states`).join(', ')}`
				)
		}
		return true
	},
	cross: async (name) => {
		const differences = await cross(
			await graphAndSave(name),
			join(atlasOut, `${name}.model.json`)
		)
		for (const d of differences) console.log(`DIFF  ${name} ${d}`)
		if (!differences.length)
			console.log(
				`same  ${name}: starts, states, edges, invariants and db_ok match the Quint atlas`
			)
		return !differences.length
	},
	drive: async (name) => {
		const passThrough = rest.filter(
			(a) => a.startsWith('--') && !/^--(dir|atlas)=/.test(a)
		)
		return testSpec(specOf(name), passThrough) === 0
	},
}

if (command === 'view') await serve(out, Number(flags.get('port') ?? 4174))
else if (command === 'run' || command in steps) {
	const names = await features()
	await mkdir(out, { recursive: true })
	const order = command === 'run' ? ['check', 'cross'] : [command]
	let failed = false
	for (const name of names)
		for (const step of order) if (!(await steps[step](name))) failed = true
	process.exit(failed ? 1 : 0)
} else {
	console.log(`usage: atlas-spock <command> [feature] [--dir=atlas-spock] [--atlas=atlas] [--port=4174]

  check   model-check every model, lint the spec, check its format
  graph   read every model's graph and which layer blocks each action
  cross   graph, then compare with the Quint atlas
  drive   run the spec's test blocks against real code
  run     check, then cross
  view    open the viewer on the graphs`)
	process.exit(command === 'help' ? 0 : 1)
}
