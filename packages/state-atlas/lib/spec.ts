// Loads a feature's spec, written in TLA+ or in Quint, as the TLA+ module TLC
// runs plus the actions and guards read out of the source text.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export type Guard = {
	kind: 'db' | 'tested' | 'untested'
	/** The guarded condition, as the spec writes it. */
	expr: string
	/** The guard's trailing comment in the spec, if it has one. */
	comment: string | null
}

export type Spec = {
	/** The source file's name, e.g. Friends.qnt. */
	file: string
	/** The module text TLC is given. For Quint, the compiler's output. */
	tla: string
	/** The jar that holds TLC and the standard modules this text extends. */
	jar: string
	actions: Array<{ name: string; guards: Array<Guard> }>
}

const KIND = { Db: 'db', Tested: 'tested', Untested: 'untested' } as const
type Wrapper = keyof typeof KIND

/** `workDir` is where the Quint compiler runs, since Apalache leaves files behind. */
export async function loadSpec(
	featureDir: string,
	module: string,
	workDir: string
): Promise<Spec> {
	const tlaFile = join(featureDir, `${module}.tla`)
	const quintFile = join(featureDir, `${module}.qnt`)
	if (existsSync(tlaFile) && existsSync(quintFile))
		throw new Error(
			`${featureDir} has both ${module}.tla and ${module}.qnt: keep one`
		)
	if (existsSync(quintFile)) {
		const text = await readFile(quintFile, 'utf8')
		const tla = await compileQuint(quintFile, workDir)
		return {
			file: `${module}.qnt`,
			tla,
			jar: apalacheJar(),
			actions: quintActions(text),
		}
	}
	if (!existsSync(tlaFile))
		throw new Error(`${featureDir} has no ${module}.tla or ${module}.qnt`)
	const text = await readFile(tlaFile, 'utf8')
	return {
		file: `${module}.tla`,
		tla: text,
		jar: await tlcJar(),
		actions: tlaActions(text),
	}
}

// ---- TLA+ -------------------------------------------------------------------

function tlaActions(text: string): Spec['actions'] {
	const next = /^Next ==([\s\S]*?)^-{4,}/m.exec(text)
	if (!next)
		throw new Error('the spec needs a Next definition, closed by a ---- line')
	return (next[1].match(/\w+/g) ?? []).map((name) => {
		const body =
			new RegExp(`^${name} ==\\n([\\s\\S]*?)\\n\\n`, 'm').exec(text)?.[1] ?? ''
		return {
			name,
			guards: [
				...body.matchAll(
					/\/\\ (Db|Tested|Untested)\((.*?)\)(?:\s*\\\* (.*))?$/gm
				),
			].map((m) => ({
				kind: KIND[m[1] as Wrapper],
				expr: m[2],
				comment: m[3] ?? null,
			})),
		}
	})
}

const TLC = {
	version: '1.8.0',
	sha256: '05d7411488abe0abaa2a9f6c8cbb2a1cfa5003e25775b3b8e4c80999bb32f63e',
}

/** The TLC jar: ATLAS_TLC_JAR if set, else a copy downloaded once into node_modules/.cache and checked against a pinned hash. */
async function tlcJar() {
	if (process.env.ATLAS_TLC_JAR) return process.env.ATLAS_TLC_JAR
	const jar = join(
		process.cwd(),
		'node_modules',
		'.cache',
		'tla2tools',
		`tla2tools-${TLC.version}.jar`
	)
	if (!existsSync(jar)) {
		await mkdir(join(jar, '..'), { recursive: true })
		// curl, not fetch: it follows the proxy settings a CI box or sandbox already has
		await run('curl', [
			'-fsSL',
			'-o',
			`${jar}.part`,
			`https://github.com/tlaplus/tlaplus/releases/download/v${TLC.version}/tla2tools.jar`,
		])
		await rename(`${jar}.part`, jar)
	}
	const hash = createHash('sha256')
		.update(await readFile(jar))
		.digest('hex')
	if (hash !== TLC.sha256)
		throw new Error(`${jar} is not TLC ${TLC.version}: delete it and run again`)
	return jar
}

// ---- Quint ------------------------------------------------------------------

const quint = createRequire(import.meta.url)

function quintCli() {
	let pkg: string
	try {
		pkg = quint.resolve('@informalsystems/quint/package.json')
	} catch {
		throw new Error(
			'a .qnt spec needs the @informalsystems/quint package installed'
		)
	}
	const { bin } = JSON.parse(readFileSync(pkg, 'utf8')) as {
		bin: { quint: string }
	}
	return join(dirname(pkg), bin.quint)
}

/** Quint's own compiler turns the spec into a TLA+ module, through an Apalache server it downloads on first use and stops when it exits. */
async function compileQuint(file: string, workDir: string) {
	// Apalache writes an _apalache-out folder into its working directory.
	const cwd = join(workDir, 'quint')
	await rm(cwd, { recursive: true, force: true })
	await mkdir(cwd, { recursive: true })
	const out = await run(
		process.execPath,
		[
			quintCli(),
			'compile',
			'--target',
			'tlaplus',
			'--init',
			'Init',
			'--step',
			'Next',
			'--verbosity',
			'0',
			file,
		],
		{ cwd, maxBuffer: 1 << 26 }
	).catch((e: { stderr?: string; stdout?: string; message: string }) => {
		throw new Error(
			`quint could not compile ${file}:\n${e.stderr || e.stdout || e.message}`
		)
	})
	const start = out.stdout.search(/^-+ MODULE /m)
	if (start < 0)
		throw new Error(`quint compiled ${file} to something that is not TLA+`)
	return out.stdout.slice(start)
}

/** The compiled module extends Apalache's own modules, which ship in Apalache's jar beside a TLC. Quint's TLC backend runs the same jar. */
function apalacheJar() {
	const { DEFAULT_APALACHE_VERSION_TAG: version } = quint(
		'@informalsystems/quint/dist/src/apalache.js'
	) as { DEFAULT_APALACHE_VERSION_TAG: string }
	const { apalacheDistDir } = quint(
		'@informalsystems/quint/dist/src/config.js'
	) as { apalacheDistDir: (version: string) => string }
	const jar = join(apalacheDistDir(version), 'apalache', 'lib', 'apalache.jar')
	if (!existsSync(jar))
		throw new Error(`quint compile ran, but there is no Apalache jar at ${jar}`)
	return jar
}

function quintActions(text: string): Spec['actions'] {
	const next = /^\s*action Next = any \{([\s\S]*?)\}/m.exec(text)
	if (!next) throw new Error('the spec needs `action Next = any { ... }`')
	const names = next[1].replace(/\/\/.*$/gm, '').match(/\w+/g) ?? []
	return names.map((name) => {
		const from = new RegExp(`^([ \\t]*)action ${name} =`, 'm').exec(text)
		if (!from) throw new Error(`Next names ${name}, which is not an action`)
		const rest = text.slice(from.index + from[0].length)
		// The body runs to the next declaration at the action's own indentation.
		const end = rest.search(new RegExp(`^${from[1]}[^\\s}]`, 'm'))
		const body = end < 0 ? rest : rest.slice(0, end)
		return {
			name,
			guards: [
				...body.matchAll(
					/^\s*(Db|Tested|Untested)\((.*?)\),?[ \t]*(?:\/\/ (.*))?$/gm
				),
			].map((m) => ({
				kind: KIND[m[1] as Wrapper],
				expr: m[2],
				comment: m[3] ?? null,
			})),
		}
	})
}
