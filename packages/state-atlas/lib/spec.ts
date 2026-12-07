// Loads a feature's Quint spec as the TLA+ module TLC runs, the definitions
// the probe runs need, and the actions and guards the explorer lists.

import { existsSync } from 'node:fs'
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
	/** The module text TLC is given: the Quint compiler's output. */
	tla: string
	/**
	 * `Universe`, every state of the lattice, and `Frozen`, a step that changes
	 * nothing, written in terms of the spec's variables.
	 */
	probeDefs: Array<string>
	actions: Array<SpecAction>
}

/** `cacheDir` keeps compiled specs between runs. */
export async function loadSpec(
	featureDir: string,
	meta: Meta,
	cacheDir: string
): Promise<Spec> {
	const { module } = meta
	const quintFile = join(featureDir, `${module}.qnt`)
	if (!existsSync(quintFile))
		throw new Error(
			existsSync(join(featureDir, `${module}.tla`))
				? `${featureDir} has ${module}.tla but no ${module}.qnt: the atlas reads only Quint specs, so write the spec as ${module}.qnt`
				: `${featureDir} has no ${module}.qnt`
		)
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
		actions: q.actions,
	}
}
