// The state's fields and the actions, read from `spock x types`, and the
// lattice they make: every combination of field values, numbered in mixed
// radix with the first field as the most significant digit.

export type Dim = { name: string; values: Array<string> }

export type Shape = {
	struct: string
	dims: Array<Dim>
	actions: Array<string>
}

export type StateValue = Record<string, string | boolean>

export function readShape(types: string): Shape {
	const struct = /^export type State = Spock_(\w+);$/m.exec(types)?.[1]
	if (!struct) throw new Error('spock x types named no State type')
	const body = new RegExp(
		`^export interface Spock_${struct} \\{\\n([\\s\\S]*?)^\\}`,
		'm'
	).exec(types)?.[1]
	if (body === undefined) throw new Error(`no interface for ${struct}`)
	const dims = [...body.matchAll(/readonly "(\w+)": (\w+);/g)].map(
		([, name, type]) => ({ name, values: valuesOf(types, name, type) })
	)
	const stepUnion = /^export type StepAction = (.*);$/m.exec(types)?.[1] ?? ''
	const actions = [...stepUnion.matchAll(/"(\w+)"/g)].map(([, a]) => a)
	return { struct, dims, actions }
}

function valuesOf(types: string, field: string, type: string) {
	if (type === 'boolean') return ['false', 'true']
	const union = new RegExp(`^export type ${type} = (.*);$`, 'm').exec(types)
	const values = [...(union?.[1] ?? '').matchAll(/"(\w+)"/g)].map(([, v]) => v)
	if (!values.length)
		throw new Error(
			`${field} has type ${type}: the lattice takes enums without fields and Bool only`
		)
	return values
}

export function lattice(shape: Shape) {
	const radix = shape.dims.map((d) => d.values.length)
	const stride = radix.map((_, i) =>
		radix.slice(i + 1).reduce((a, b) => a * b, 1)
	)
	const total = radix.reduce((a, b) => a * b, 1)
	const decode = (n: number): StateValue =>
		Object.fromEntries(
			shape.dims.map((d, i) => {
				const literal = d.values[Math.floor(n / stride[i]) % radix[i]]
				return [d.name, d.values[0] === 'false' ? literal === 'true' : literal]
			})
		)
	const encode = (state: StateValue) =>
		shape.dims.reduce((sum, d, i) => {
			const digit = d.values.indexOf(String(state[d.name]))
			if (digit < 0)
				throw new Error(
					`${d.name} = ${String(state[d.name])} is off the lattice`
				)
			return sum + digit * stride[i]
		}, 0)
	return { total, decode, encode }
}

// A copy of the spec that adds, for each model, a model that starts in
// every state of the lattice, so a session can read the steps from any state.
export function sweepSource(
	source: string,
	shape: Shape,
	models: Array<string>
) {
	const picks = shape.dims
		.map((d) => `        let ${d.name} = one_of({${d.values.join(', ')}});`)
		.join('\n')
	const fields = shape.dims.map((d) => d.name).join(', ')
	const sweeps = models.map(
		(m) =>
			`model ${sweepModel(m)} {\n    ..${m};\n    init = ${shape.struct}::sweep_any;\n    invariants = [];\n    expect = ok;\n}\n`
	)
	return `${source}
impl ${shape.struct} {
    action sweep_any() -> ${shape.struct} {
${picks}
        ${shape.struct} { ${fields} }
    }
}

${sweeps.join('\n')}`
}

export const sweepModel = (model: string) => `sweep__${model}`

export const modelNames = (source: string) =>
	[...source.matchAll(/^model (\w+) \{/gm)].map(([, m]) => m)
