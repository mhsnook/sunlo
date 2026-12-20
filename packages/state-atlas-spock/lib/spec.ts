// What the tool reads from a feature's spec: the state's fields and values
// and the action names from `spock x types`, the models and state functions
// from the source. The lattice is every combination of field values,
// numbered in mixed radix with the first field as the most significant digit.
import { readFile } from 'node:fs/promises'
import { typesOf } from './spock.ts'

export type Dim = { name: string; kind: 'bool' | 'enum'; values: Array<string> }

export type Spec = {
	source: string
	struct: string
	dims: Array<Dim>
	actions: Array<string>
	models: Array<string>
	invariants: Array<string>
	hasDbOk: boolean
}

export type StateValue = Record<string, string | boolean>

export async function readSpec(path: string): Promise<Spec> {
	const source = await readFile(path, 'utf8')
	const models = [...source.matchAll(/^model (\w+) \{/gm)].map(([, m]) => m)
	if (!models.length) throw new Error(`${path} has no model`)
	const types = models.map((m) => typesOf(path, m))
	const struct = /^export type State = Spock_(\w+);$/m.exec(types[0])?.[1]
	if (!struct) throw new Error('spock x types named no State type')
	const body = new RegExp(
		`^export interface Spock_${struct} \\{\\n([\\s\\S]*?)^\\}`,
		'm'
	).exec(types[0])?.[1]
	if (body === undefined) throw new Error(`no interface for ${struct}`)
	const dims = [...body.matchAll(/readonly "(\w+)": (\w+);/g)].map(
		([, name, type]) => dimOf(types[0], name, type)
	)
	const actions = new Set<string>()
	for (const text of types) {
		const steps = /^export type StepAction = (.*);$/m.exec(text)?.[1] ?? ''
		for (const [, name] of steps.matchAll(/"(\w+)"/g)) actions.add(name)
	}
	const invariants = new Set<string>()
	for (const [, list] of source.matchAll(/^\s*invariants = \[([^\]]*)\];/gm))
		for (const [, name] of list.matchAll(/\w+::(\w+)/g)) invariants.add(name)
	return {
		source,
		struct,
		dims,
		actions: [...actions],
		models,
		invariants: [...invariants],
		hasDbOk: /^\s*fn db_ok\(self\) -> Bool/m.test(source),
	}
}

function dimOf(types: string, name: string, type: string): Dim {
	if (type === 'boolean')
		return { name, kind: 'bool', values: ['false', 'true'] }
	const union = new RegExp(`^export type ${type} = (.*);$`, 'm').exec(types)
	const values = [...(union?.[1] ?? '').matchAll(/"(\w+)"/g)].map(([, v]) => v)
	if (!values.length)
		throw new Error(
			`${name} has type ${type}: the lattice takes enums without fields and Bool only`
		)
	return { name, kind: 'enum', values }
}

export function lattice(dims: Array<Dim>) {
	const radix = dims.map((d) => d.values.length)
	const stride = radix.map((_, i) =>
		radix.slice(i + 1).reduce((a, b) => a * b, 1)
	)
	const total = radix.reduce((a, b) => a * b, 1)
	const digit = (n: number, i: number) => Math.floor(n / stride[i]) % radix[i]
	const decode = (n: number): StateValue =>
		Object.fromEntries(
			dims.map((d, i) => {
				const literal = d.values[digit(n, i)]
				return [d.name, d.kind === 'bool' ? literal === 'true' : literal]
			})
		)
	const encode = (state: StateValue) =>
		dims.reduce((sum, d, i) => {
			const index = d.values.indexOf(String(state[d.name]))
			if (index < 0)
				throw new Error(
					`${d.name} = ${String(state[d.name])} is off the lattice`
				)
			return sum + index * stride[i]
		}, 0)
	const literals = (n: number) => dims.map((d, i) => d.values[digit(n, i)])
	return { total, decode, encode, literals }
}

export const sweepModel = (model: string) => `sweep__${model}`
export const startModel = (model: string) => `start__${model}`
export const probeModel = 'probe__'
export const probeAction = (fn: string) => `probe_${fn}`

const model = (name: string, base: string, lines: Array<string>) =>
	`model ${name} {\n    ..${base};\n${lines.map((l) => `    ${l}\n`).join('')}    invariants = [];\n    expect = ok;\n}\n`

// A copy of the spec with models that a session can push any lattice state
// into, all without invariants:
// - sweep__<model> starts anywhere, so its steps from each state are read;
// - start__<model> keeps the model's init and only stutters, so a fresh
//   session's steps lead to its starting states;
// - probe__ starts anywhere and only stutters, once for each state function
//   that is true there.
export function sweepSource(spec: Spec, probed: Array<string>) {
	const { struct, dims } = spec
	const picks = dims
		.map((d) => `        let ${d.name} = one_of({${d.values.join(', ')}});`)
		.join('\n')
	const probes = probed.map(
		(fn) =>
			`    action ${probeAction(fn)}(self) -> ${struct} {\n        require self.${fn}();\n        self\n    }`
	)
	const probeBlock = probed.length
		? `\n${probes.join('\n\n')}\n\n    action probe_all(self) -> ${struct} {\n        any {\n${probed.map((fn) => `            self.${probeAction(fn)}(),`).join('\n')}\n        }\n    }\n`
		: ''
	return [
		spec.source,
		`impl ${struct} {
    action sweep_any() -> ${struct} {
${picks}
        ${struct} { ${dims.map((d) => d.name).join(', ')} }
    }

    action stay__(self) -> ${struct} {
        self
    }
${probeBlock}}
`,
		...spec.models.map((m) =>
			model(sweepModel(m), m, [`init = ${struct}::sweep_any;`])
		),
		...spec.models.map((m) =>
			model(startModel(m), m, [`next = ${struct}::stay__;`])
		),
		...(probed.length
			? [
					model(probeModel, spec.models[0], [
						`init = ${struct}::sweep_any;`,
						`next = ${struct}::probe_all;`,
					]),
				]
			: []),
	].join('\n')
}
