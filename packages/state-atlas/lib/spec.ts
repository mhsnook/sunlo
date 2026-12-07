// Loads a feature's Quint spec: its state variable, checked against
// meta.json's dims, and the actions and guards the explorer lists.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { readQuint, type StateVariable } from './quint.ts'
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
	/** The source file's full path. */
	path: string
	module: string
	state: StateVariable
	actions: Array<SpecAction>
}

export async function loadSpec(featureDir: string, meta: Meta): Promise<Spec> {
	const { module } = meta
	const path = join(featureDir, `${module}.qnt`)
	if (!existsSync(path))
		throw new Error(
			existsSync(join(featureDir, `${module}.tla`))
				? `${featureDir} has ${module}.tla but no ${module}.qnt: the atlas reads only Quint specs, so write the spec as ${module}.qnt`
				: `${featureDir} has no ${module}.qnt`
		)
	const q = await readQuint(path, module)
	const dims = meta.dims.map((d) => d.name).toSorted()
	const fields = q.state.fields.map((f) => f.name).toSorted()
	if (JSON.stringify(dims) !== JSON.stringify(fields))
		throw new Error(
			`${path}: ${q.state.name} has the fields ${fields.join(', ')}, but meta.json's dims are ${dims.join(', ')}`
		)
	for (const f of q.state.fields)
		if (f.type === 'int')
			for (const v of meta.dims.find((d) => d.name === f.name)!.values)
				if (!/^(0|-?[1-9]\d*)$/.test(v))
					throw new Error(
						`${path}: ${f.name} is an int, but meta.json lists the value "${v}" for it, which is not an integer written the way the evaluator writes one`
					)
	return {
		file: `${module}.qnt`,
		path,
		module,
		state: q.state,
		actions: q.actions,
	}
}
