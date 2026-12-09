// Random walks from the starting state through the real database. Each step
// sends one spec action as the person it belongs to, through the real
// triggers, and compares the rows read back with the spec's next state.
// fast-check picks the walks and shrinks a failing one to the shortest that
// still fails. `hammer` stages each state with triggers off and takes one
// step, so it cannot see behaviour that depends on how the rows got there.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import fc from 'fast-check'
import pg from 'pg'
import { lattice } from './lattice.ts'
import { stepper, type Values } from './quint.ts'
import { admin, attempt, become, say } from './session.ts'
import { loadSpec } from './spec.ts'
import type { Adapter, Meta } from './types.ts'

export type WalkOptions = {
	/** How many walks to try. */
	runs?: number
	/** The longest walk. */
	steps?: number
	/** Replays the walks of an earlier run. */
	seed?: number
}

export type WalkResult = {
	runs: number
	/** Statements sent, and how many the database accepted. */
	sent: number
	accepted: number
	held: boolean
	seed: number
	/** The shortest failing walk fast-check found, step by step. */
	counterexample?: Array<string>
	error?: string
	skipped?: string
}

type Model = { st: Values }
type Real = { log: Array<string> }

export async function walk(
	name: string,
	featureDir: string,
	outDir: string,
	{ runs = 200, steps = 12, seed = Date.now() % 2 ** 31 }: WalkOptions = {},
	log = console.log
): Promise<WalkResult> {
	const meta: Meta = JSON.parse(
		await readFile(join(featureDir, 'meta.json'), 'utf8')
	)
	const spec = await loadSpec(featureDir, meta)
	const adapter: Adapter = (
		await import(pathToFileURL(join(featureDir, 'adapter.ts')).href)
	).default
	if (!adapter.walks) {
		const skipped =
			'the adapter does not set walks: true, so its statements may target only the rows stage() writes'
		log(`${meta.title}: ${skipped}`)
		return { runs: 0, sent: 0, accepted: 0, held: true, seed, skipped }
	}
	const names = spec.actions.map((a) => a.name)
	// What the database alone allows: a direct request skips the app's guards.
	const model = await stepper(
		spec.path,
		spec.module,
		spec.state,
		['tested', 'untested'],
		names,
		join(outDir, 'quint', name)
	)
	const { encode } = lattice(meta.dims)
	const show = (st: Values) =>
		meta.dims.map((d) => `${d.name}=${st[d.name]}`).join(' ')

	const c = new pg.Client(adapter.database)
	await c.connect()
	const db = admin(c)

	class Step implements fc.AsyncCommand<Model, Real> {
		readonly action: string
		constructor(action: string) {
			this.action = action
		}
		check(m: Readonly<Model>) {
			const a = adapter.actions[this.action]
			return !a?.scope || a.scope(m.st)
		}
		async run(m: Model, r: Real) {
			taken++
			const before = m.st
			const expected = model.step(this.action, before) ?? before
			const a = adapter.actions[this.action]
			let outcome = 'model only: the adapter has no statement for it'
			if (a) {
				await become(c, a.as(before))
				const out = await a.run(
					(sql, params) => attempt(c, sql, params),
					before
				)
				await c.query('reset role')
				outcome = say(out)
				sent++
				if (out.ok) accepted++
			}
			// `read` takes the expected state for the variables no table holds, such as whether someone signed up.
			const observed = await adapter.read(db, expected)
			r.log.push(`${this.action}: ${outcome} → ${show(observed)}`)
			if (encode(observed) !== encode(expected))
				throw new Error(
					`after ${this.action} from ${show(before)}, the spec gives ${show(expected)} and the database holds ${show(observed)}`
				)
			m.st = expected
		}
		toString() {
			return this.action
		}
	}

	let walks = 0
	let sent = 0
	let taken = 0
	let accepted = 0
	// Shrinking moves only to a walk that still fails, so the last failing walk is the shrunk one.
	let lastFailure: Array<string> = []
	const property = fc.asyncProperty(
		fc.commands(
			names.map((n) => fc.constant(new Step(n))),
			{ maxCommands: steps, size: 'max' }
		),
		async (cmds) => {
			walks++
			const real: Real = { log: [] }
			await c.query('begin')
			try {
				await adapter.stage(db, meta.init)
				await fc.asyncModelRun(
					() => ({ model: { st: { ...meta.init } }, real }),
					cmds
				)
			} catch (e) {
				lastFailure = real.log
				throw e
			} finally {
				await c.query('rollback')
			}
		}
	)

	try {
		const details = await fc.check(property, { numRuns: runs, seed })
		if (!details.failed) {
			log(
				`${meta.title}: ${runs} walks from the starting state, averaging ${(taken / runs).toFixed(1)} steps (at most ${steps}), all as specified; ${accepted} of ${sent} statements accepted (seed ${seed})`
			)
			return { runs, sent, accepted, held: true, seed }
		}
		const error =
			details.errorInstance instanceof Error
				? details.errorInstance.message
				: String(details.errorInstance)
		log(
			`${meta.title}: BREACHED after ${walks} walks (seed ${seed}, path ${details.counterexamplePath})`
		)
		log(`  ${error}`)
		for (const line of lastFailure) log(`    ${line}`)
		return {
			runs: details.numRuns,
			sent,
			accepted,
			held: false,
			seed,
			counterexample: lastFailure,
			error,
		}
	} finally {
		await c.end()
	}
}
