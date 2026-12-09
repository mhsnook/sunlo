#!/usr/bin/env node
// atlas check [feature]    explore each feature's spec and classify every state;
//                           --cross-check also runs TLC and compares (needs Java)
// atlas hammer [feature]   fire every action at the real database and compare
// atlas walk [feature]     random walks from the starting state through the real database
// atlas report [feature]   print what was found
// atlas view               open the explorer on the results
// atlas run [feature]      check, hammer, report

import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { stopApalache } from '../lib/apalache.ts'
import { check } from '../lib/check.ts'
import { fold } from '../lib/fold.ts'
import { hammer } from '../lib/hammer.ts'
import { report } from '../lib/report.ts'
import { serve } from '../lib/serve.ts'
import { walk } from '../lib/walk.ts'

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
const dir = resolve(flags.get('dir') ?? 'atlas')
const out = join(dir, '.out')

async function features() {
	if (!existsSync(dir))
		throw new Error(
			`no ${dir}: run this from a project that has an atlas/ folder, or pass --dir=`
		)
	const names = (await readdir(dir, { withFileTypes: true }))
		.filter(
			(e) => e.isDirectory() && existsSync(join(dir, e.name, 'meta.json'))
		)
		.map((e) => e.name)
	if (only && !names.includes(only))
		throw new Error(
			`no feature "${only}" in ${dir} (found: ${names.join(', ')})`
		)
	return only ? [only] : names
}
const hasAdapter = (name: string) => existsSync(join(dir, name, 'adapter.ts'))

const steps: Record<string, (name: string) => Promise<void>> = {
	check: async (name) => {
		await check(name, join(dir, name), out, console.log, {
			crossCheck: flags.has('cross-check'),
		})
		await fold(name, join(dir, name), out)
	},
	hammer: async (name) => {
		if (!hasAdapter(name))
			return console.log(
				`${name}: no adapter.ts, so nothing was run against a database`
			)
		await hammer(name, join(dir, name), out)
		await fold(name, join(dir, name), out)
	},
	walk: async (name) => {
		if (!hasAdapter(name))
			return console.log(
				`${name}: no adapter.ts, so nothing was run against a database`
			)
		const number = (flag: string) =>
			flags.has(flag) ? Number(flags.get(flag)) : undefined
		await walk(name, join(dir, name), out, {
			runs: number('runs'),
			steps: number('steps'),
			seed: number('seed'),
		})
	},
	report: async (name) => console.log(await report(name, join(dir, name), out)),
}

// A signal sent to this process alone, not its group, would leave the Apalache
// server running: stop it first, then exit as the signal would have.
for (const [signal, code] of [
	['SIGINT', 130],
	['SIGTERM', 143],
] as const)
	process.once(signal, () => {
		void stopApalache().finally(() => process.exit(code))
	})

if (command === 'view') await serve(dir, out, Number(flags.get('port') ?? 4173))
else if (command === 'run' || command in steps)
	try {
		for (const name of await features())
			if (command === 'run') {
				await steps.check(name)
				await steps.hammer(name)
				await steps.report(name)
			} else await steps[command](name)
	} finally {
		await stopApalache()
	}
else
	console.log(
		'usage: atlas <check|hammer|walk|report|run|view> [feature] [--dir=atlas] [--port=4173] [--cross-check] [--runs=200] [--steps=12] [--seed=]'
	)
