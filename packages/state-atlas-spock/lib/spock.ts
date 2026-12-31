import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const spockVersion = '0.18.0'

let spockPath: string | undefined

// The spock-cli package holds every platform's binary (≈190 MB), so it is
// fetched on first use into pnpm's dlx cache, not installed with the workspace.
export function spockBin(): string {
	if (spockPath) return spockPath
	const fromEnv = process.env.SPOCK_BIN
	const path = fromEnv ?? dlxBinary()
	const version = execFileSync(path, ['--version'], { encoding: 'utf8' })
	if (!version.includes(spockVersion))
		throw new Error(
			`${path} is ${version.trim()}, and state-atlas-spock needs spock ${spockVersion}`
		)
	spockPath = path
	return path
}

function dlxBinary() {
	const found = execFileSync(
		'pnpm',
		[
			'--silent',
			`--package=spock-cli@${spockVersion}`,
			'dlx',
			'sh',
			'-c',
			'command -v spock',
		],
		{ encoding: 'utf8' }
	)
	const shim = found.trim().split('\n').at(-1) ?? ''
	const native = join(
		dirname(dirname(shim)),
		'spock-cli',
		'vendor',
		`${process.platform}-${process.arch}`,
		'spock'
	)
	return existsSync(native) ? native : shim
}

export type CheckResult = {
	model: string
	outcome: { kind: string; name?: string }
	distinct: number
	expected: string
	passed: boolean
}

export type LintReport = {
	model: string
	lints: Array<{ code?: string; kind?: string; message?: string }>
}

function jsonLines<T>(args: Array<string>): Array<T> {
	const run = spawnSync(spockBin(), args, {
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	})
	const lines = run.stdout.split('\n').filter((l) => l.startsWith('{'))
	if (!lines.length)
		throw new Error(`spock ${args.join(' ')} printed no JSON:\n${run.stderr}`)
	return lines.map((l) => JSON.parse(l) as T)
}

export const checkModels = (spec: string) =>
	jsonLines<CheckResult>(['check', spec, '--json'])

export const lintModels = (spec: string) =>
	jsonLines<LintReport>(['lint', spec, '--json'])

export const typesOf = (spec: string, model: string) =>
	execFileSync(spockBin(), ['x', 'types', spec, '--model', model], {
		encoding: 'utf8',
	})

export const formatted = (spec: string) =>
	spawnSync(spockBin(), ['fmt', '--check', spec]).status === 0

export function testSpec(spec: string, extraArgs: Array<string>) {
	const run = spawnSync(spockBin(), ['test', spec, ...extraArgs], {
		stdio: 'inherit',
	})
	return run.status ?? 1
}
