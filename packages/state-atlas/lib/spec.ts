// Loads a feature's spec as the TLA+ module TLC runs, the definitions the
// probe runs need, and the actions and guards the explorer lists.

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadQuint } from './quint.ts'
import type { Meta } from './types.ts'

export type Guard = {
	kind: 'db' | 'tested' | 'untested'
	/** The guarded condition, as the spec writes it. */
	expr: string
	/** The guard's trailing comment in the spec, if it has one. */
	comment: string | null
}

export type SpecAction = { name: string; guards: Array<Guard> }

export type Spec = {
	/** The source file's name, e.g. Friends.qnt. */
	file: string
	/** The module text TLC is given. For Quint, the compiler's output. */
	tla: string
	/**
	 * `Universe`, every state of the lattice, and `Frozen`, a step that changes
	 * nothing, written in terms of the spec's variables.
	 */
	probeDefs: Array<string>
	/** Invariants checked on every run besides those in meta.json. */
	typeInvariants: Array<string>
	actions: Array<SpecAction>
}

/** `cacheDir` keeps compiled Quint specs between runs. */
export async function loadSpec(
	featureDir: string,
	meta: Meta,
	cacheDir: string
): Promise<Spec> {
	const { module } = meta
	const tlaFile = join(featureDir, `${module}.tla`)
	const quintFile = join(featureDir, `${module}.qnt`)
	if (existsSync(tlaFile) && existsSync(quintFile))
		throw new Error(
			`${featureDir} has both ${module}.tla and ${module}.qnt: keep one`
		)
	if (existsSync(quintFile)) {
		const q = await loadQuint(quintFile, module, cacheDir)
		const dims = meta.dims.map((d) => d.name).toSorted()
		const fields = q.state.fields.map((f) => f.name).toSorted()
		if (JSON.stringify(dims) !== JSON.stringify(fields))
			throw new Error(
				`${quintFile}: ${q.state.name} has the fields ${fields.join(', ')}, but meta.json's dims are ${dims.join(', ')}`
			)
		const type = new Map(q.state.fields.map((f) => [f.name, f.type]))
		const domain = (d: Meta['dims'][number]) =>
			`{${d.values.map((v) => (type.get(d.name) === 'int' ? v : `"${v}"`)).join(', ')}}`
		return {
			file: `${module}.qnt`,
			tla: q.tla,
			probeDefs: [
				`Universe == ${q.state.name} \\in [${meta.dims.map((d) => `${d.name}: ${domain(d)}`).join(', ')}]`,
				`Frozen == UNCHANGED ${q.state.name}`,
			],
			typeInvariants: [],
			actions: q.actions,
		}
	}
	if (!existsSync(tlaFile))
		throw new Error(`${featureDir} has no ${module}.qnt or ${module}.tla`)
	const text = await readFile(tlaFile, 'utf8')
	return {
		file: `${module}.tla`,
		tla: text,
		probeDefs: ['Universe == TypeOK', 'Frozen == UNCHANGED vars'],
		typeInvariants: ['TypeOK'],
		actions: tlaActions(text),
	}
}

// ---- TLA+, read until every spec is ported to Quint -------------------------

const KIND = { Db: 'db', Tested: 'tested', Untested: 'untested' } as const

function tlaActions(text: string): Array<SpecAction> {
	const next = /^Next ==([\s\S]*?)^-{4,}/m.exec(text)
	if (!next)
		throw new Error('the spec needs a Next definition, closed by a ---- line')
	if (!/^\s*(?:\\\/\s*)?\w+(?:\s*\\\/\s*\w+)*\s*$/.test(next[1]))
		throw new Error('Next must be a disjunction of action names: \\/ A \\/ B')
	const names: Array<string> = next[1].match(/\w+/g) ?? []
	const twice = names.find((n, i) => names.indexOf(n) !== i)
	if (twice) throw new Error(`Next names ${twice} twice`)
	return names.map((name) => {
		const body =
			new RegExp(`^${name} ==\\n([\\s\\S]*?)\\n\\n`, 'm').exec(text)?.[1] ?? ''
		return {
			name,
			guards: [
				...body.matchAll(
					/\/\\ (Db|Tested|Untested)\((.*)\)(?:\s*\\\* (.*))?$/gm
				),
			].map((m) => ({
				kind: KIND[m[1] as keyof typeof KIND],
				expr: m[2],
				comment: m[3] ?? null,
			})),
		}
	})
}
