import type { State } from './types.ts'

export function lattice(dims: { name: string; values: string[] }[]) {
	const radix = dims.map((d) => d.values.length)
	const stride = radix.map((_, i) =>
		radix.slice(i + 1).reduce((a, b) => a * b, 1)
	)
	return {
		total: radix.reduce((a, b) => a * b, 1),
		decode: (s: number): State =>
			Object.fromEntries(
				dims.map((d, i) => [
					d.name,
					d.values[Math.floor(s / stride[i]) % radix[i]],
				])
			),
		encode: (st: State): number =>
			dims.reduce((acc, d, i) => {
				const v = d.values.indexOf(st[d.name])
				if (v < 0)
					throw new Error(
						`${d.name}=${st[d.name]} is not a value the model lists`
					)
				return acc + v * stride[i]
			}, 0),
		differs: (a: State, b: State) =>
			dims.filter((d) => a[d.name] !== b[d.name]).map((d) => d.name),
	}
}
