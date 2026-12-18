#!/usr/bin/env node
// atlas-spock check [feature]   model-check every model, then lint the spec
// atlas-spock graph [feature]   read every model's graph and which layer blocks what
// atlas-spock cross [feature]   compare the graphs with the Quint atlas's
// atlas-spock drive [feature]   run the spec's test blocks against real code
// atlas-spock run [feature]     check, then cross (which writes the graph too)

import { existsSync } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { cross } from '../lib/cross.ts'
import { graph } from '../lib/graph.ts'
import { checkModels, lintModels, testSpec } from '../lib/spock.ts'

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
		const lints = lintModels(specOf(name)).filter((r) => r.lints.length)
		for (const r of lints)
			for (const lint of r.lints)
				console.log(
					`lint  ${name} ${r.model} ${lint.code ?? ''}: ${lint.message ?? JSON.stringify(lint)}`
				)
		return results.every((r) => r.passed)
	},
	graph: async (name) => {
		const result = await graphAndSave(name)
		for (const [model, g] of Object.entries(result.models))
			console.log(
				`${name} ${model.padEnd(24)} ${String(g.reached).padStart(6)} states reached, ${g.edges.length / 3} edges`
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
			console.log(`same  ${name}: all 7 graphs match the Quint atlas`)
		return !differences.length
	},
	drive: async (name) => {
		const passThrough = rest.filter(
			(a) => a.startsWith('--') && !/^--(dir|atlas)=/.test(a)
		)
		return testSpec(specOf(name), passThrough) === 0
	},
}

if (command === 'run' || command in steps) {
	await mkdir(out, { recursive: true })
	const order = command === 'run' ? ['check', 'cross'] : [command]
	let failed = false
	for (const name of await features())
		for (const step of order) if (!(await steps[step](name))) failed = true
	process.exit(failed ? 1 : 0)
} else {
	console.log(
		'usage: atlas-spock <check|graph|cross|drive|run> [feature] [--dir=atlas-spock] [--atlas=atlas]'
	)
	process.exit(command === 'help' ? 0 : 1)
}
