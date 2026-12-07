// Compiles a Quint spec to the TLA+ module TLC runs, through Quint's own
// compiler and a pinned Apalache server, and reads the state variable, the
// actions and their guards out of the compiler's JSON output.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { APALACHE, apalacheServer } from './apalache.ts'
import type { Guard, SpecAction } from './spec.ts'

const run = promisify(execFile)

/** The Quint release that goes with the pinned Apalache. Move both together. */
export const QUINT_VERSION = '0.35.0'

function quintCli() {
	let pkg: string
	try {
		pkg = createRequire(import.meta.url).resolve(
			'@informalsystems/quint/package.json'
		)
	} catch {
		throw new Error(
			'a .qnt spec needs the @informalsystems/quint package installed'
		)
	}
	const { version, bin } = JSON.parse(readFileSync(pkg, 'utf8')) as {
		version: string
		bin: { quint: string }
	}
	if (version !== QUINT_VERSION)
		throw new Error(
			`state-atlas pairs Quint ${QUINT_VERSION} with Apalache ${APALACHE.version}, but Quint ${version} is installed. Install Quint ${QUINT_VERSION}, or move both pins in lib/quint.ts and lib/apalache.ts together.`
		)
	return join(dirname(pkg), bin.quint)
}

// ---- the compiler's JSON ----------------------------------------------------

type Expr =
	| { id: number; kind: 'name'; name: string }
	| { id: number; kind: 'str'; value: string }
	| { id: number; kind: 'int' | 'bool'; value: unknown }
	| { id: number; kind: 'app'; opcode: string; args: Array<Expr> }
	| { id: number; kind: 'lambda'; params: Array<unknown>; expr: Expr }
	| { id: number; kind: 'let'; opdef: Decl; expr: Expr }

type Decl = {
	id: number
	kind: string
	name?: string
	qualifier?: string
	expr?: Expr
}

type Type =
	| { kind: 'str' | 'int' | 'bool' }
	| {
			kind: 'rec'
			fields: { fields: Array<{ fieldName: string; fieldType: Type }> }
	  }
	| { kind: string }

type Compiled = {
	main: string
	modules: Array<{ name: string; declarations: Array<Decl> }>
	types: Record<string, { type: Type }>
}

const WRAPPERS = { Db: 'db', Tested: 'tested', Untested: 'untested' } as const
type Wrapper = keyof typeof WRAPPERS
const isWrapper = (op: string): op is Wrapper => op in WRAPPERS

export type QuintSpec = {
	tla: string
	/** The one state variable, and its fields with their Quint types. */
	state: { name: string; fields: Array<{ name: string; type: 'str' | 'int' }> }
	actions: Array<SpecAction>
}

/**
 * Compiles `<featureDir>/<module>.qnt`, or reuses the output cached in
 * `cacheDir` while the source, Quint and Apalache are unchanged.
 */
export async function loadQuint(
	file: string,
	module: string,
	cacheDir: string
): Promise<QuintSpec> {
	const cli = quintCli()
	const source = await readFile(file, 'utf8')
	// Only the spec's own file is in the key. A spec that imports another .qnt
	// would also need that file's text here; none does yet.
	const key = createHash('sha256')
		.update(JSON.stringify([source, QUINT_VERSION, APALACHE.version]))
		.digest('hex')
	const cached = join(cacheDir, `${basename(file)}.json`)
	let entry = await readCache(cached)
	if (entry?.key !== key) {
		entry = { key, ...(await compile(cli, file, cacheDir)) }
		// Written whole and then renamed, so a run cut short leaves no half a file.
		const part = `${cached}.${process.pid}.part`
		await writeFile(part, JSON.stringify(entry))
		await rename(part, cached)
	}
	const { tla, compiled } = entry
	const mod = compiled.modules.find((m) => m.name === compiled.main)
	if (!mod || mod.name !== module)
		throw new Error(
			`${file} has main module ${compiled.main}, but meta.json names ${module}`
		)
	return {
		tla,
		state: stateVariable(file, mod, compiled.types),
		actions: actionsAndGuards(file, source, mod),
	}
}

type CacheEntry = { key: string; tla: string; compiled: Compiled }

/** A cached compile, or null if there is none or it cannot be read: then the spec is compiled again. */
async function readCache(file: string): Promise<CacheEntry | null> {
	if (!existsSync(file)) return null
	try {
		return JSON.parse(await readFile(file, 'utf8'))
	} catch {
		return null
	}
}

async function compile(cli: string, file: string, cacheDir: string) {
	await mkdir(cacheDir, { recursive: true })
	const endpoint = await apalacheServer(cacheDir)
	const json = join(cacheDir, `${basename(file)}.${process.pid}.json`)
	const noHome = join(cacheDir, 'no-quint-home')
	await writeFile(noHome, '')
	const attempt = () =>
		run(
			process.execPath,
			[
				cli,
				'compile',
				'--target',
				'tlaplus',
				'--init',
				'Init',
				'--step',
				'Next',
				'--server-endpoint',
				endpoint,
				'--apalache-version',
				APALACHE.version,
				'--out',
				json,
				file,
			],
			{
				cwd: cacheDir,
				maxBuffer: 1 << 26,
				// A file where Quint expects its home folder: if it ever fails to reach
				// the server above, it cannot fall back to downloading and starting an
				// Apalache of its own.
				env: { ...process.env, QUINT_HOME: noHome },
			}
		).then(
			(r) => ({ ...r, failed: false }),
			(e: { stdout?: string; stderr?: string; message: string }) => ({
				stdout: e.stdout ?? '',
				stderr: e.stderr || e.message,
				failed: true,
			})
		)
	// A server that has only just started can miss the first request's
	// deadline, and Quint then tries to start an Apalache of its own.
	let out = await attempt()
	for (let tries = 1; out.failed && out.stderr.includes(noHome); tries++) {
		if (tries === 5)
			throw new Error(
				`quint could not reach the Apalache server at ${endpoint} to compile ${file}`
			)
		await new Promise((resolve) => setTimeout(resolve, 1000 * tries))
		out = await attempt()
	}
	const compiled = existsSync(json)
		? (JSON.parse(await readFile(json, 'utf8')) as Compiled & {
				errors?: Array<{
					explanation?: string
					locs?: Array<{ start: { line: number; col: number } }>
				}>
			})
		: null
	await rm(json, { force: true })
	if (out.failed || !compiled || compiled.errors?.length)
		throw new Error(
			`quint could not compile ${file}:\n${
				compiled?.errors
					?.map((e) => {
						const at = e.locs?.[0]?.start
						return `${at ? `line ${at.line + 1}, column ${at.col + 1}: ` : ''}${e.explanation ?? JSON.stringify(e)}`
					})
					.join('\n') ||
				out.stderr ||
				out.stdout
			}`
		)
	return {
		tla: out.stdout,
		compiled: {
			main: compiled.main,
			modules: compiled.modules,
			types: compiled.types,
		},
	}
}

function stateVariable(
	file: string,
	mod: Compiled['modules'][number],
	types: Compiled['types']
): QuintSpec['state'] {
	const vars = mod.declarations.filter((d) => d.kind === 'var')
	const shape =
		'one record variable with a field for each dimension in meta.json, such as `var s: { yesA: str, kindA: str }`'
	if (vars.length !== 1)
		throw new Error(
			`${file} declares ${vars.length} variables; the atlas reads ${shape}`
		)
	const type = types[String(vars[0].id)]?.type
	if (type?.kind !== 'rec' || !('fields' in type))
		throw new Error(
			`${file}: ${vars[0].name} is not a record; the atlas reads ${shape}`
		)
	return {
		name: vars[0].name!,
		fields: type.fields.fields.map((f) => {
			if (f.fieldType.kind !== 'str' && f.fieldType.kind !== 'int')
				throw new Error(
					`${file}: field ${f.fieldName} is a ${f.fieldType.kind}; the atlas reads str and int fields`
				)
			return { name: f.fieldName, type: f.fieldType.kind }
		}),
	}
}

// ---- actions and guards -----------------------------------------------------

function children(e: Expr): Array<Expr> {
	if (e.kind === 'app') return e.args
	if (e.kind === 'lambda') return [e.expr]
	if (e.kind === 'let') return [...(e.opdef.expr ? [e.opdef.expr] : []), e.expr]
	return []
}

/** The definition an expression refers to, if it is a call or a bare name. */
const calls = (e: Expr) =>
	e.kind === 'app' ? e.opcode : e.kind === 'name' ? e.name : null

/**
 * The actions `Next` names, each with every guard it evaluates, including the
 * guards inside the definitions it calls.
 */
function actionsAndGuards(
	file: string,
	source: string,
	mod: Compiled['modules'][number]
): Array<SpecAction> {
	const defs = new Map(
		mod.declarations
			.filter((d) => d.kind === 'def' && d.name && d.expr)
			.map((d) => [d.name!, d])
	)
	const isAction = (name: string | null) =>
		name !== null && defs.get(name)?.qualifier === 'action'

	const next = defs.get('Next')
	if (!next?.expr || next.qualifier !== 'action')
		throw new Error(`${file} has no \`action Next\``)
	const names: Array<string> = []
	const findActions = (e: Expr) => {
		const name = calls(e)
		if (isAction(name)) {
			if (!names.includes(name!)) names.push(name!)
			return
		}
		children(e).forEach(findActions)
	}
	findActions(next.expr)

	// TLC labels a step with the innermost action it runs. An action that is
	// nothing but calls to other actions never gets a step of its own.
	const onlyCalls = (e: Expr): boolean =>
		isAction(calls(e)) ||
		(e.kind === 'app' &&
			(e.opcode === 'actionAll' || e.opcode === 'actionAny') &&
			e.args.every(onlyCalls))
	for (const name of names)
		if (onlyCalls(defs.get(name)!.expr!))
			throw new Error(
				`${file}: ${name} only calls other actions. TLC names a step after the innermost action it runs, so ${name}'s steps would be reported under the actions it calls. Give ${name} a condition of its own, or inline the call.`
			)

	const text = guardTexts(file, source, mod)
	return names.map((name) => {
		const guards: Array<Guard> = []
		const seen = new Set<string>()
		const walk = (e: Expr) => {
			if (e.kind === 'app' && isWrapper(e.opcode)) {
				const t = text.get(e.id)!
				guards.push({
					kind: WRAPPERS[e.opcode],
					expr: t.expr,
					comment: t.comment,
				})
				return
			}
			const callee = calls(e)
			if (callee && defs.has(callee) && !seen.has(callee)) {
				seen.add(callee)
				walk(defs.get(callee)!.expr!)
			}
			children(e).forEach(walk)
		}
		seen.add(name)
		walk(defs.get(name)!.expr!)
		return { name, guards }
	})
}

/**
 * The source text of every `Db(…)`, `Tested(…)` and `Untested(…)` call, and the
 * `//` comment after it on the line where it closes, keyed by the id the
 * compiler gave the call.
 */
function guardTexts(
	file: string,
	source: string,
	mod: Compiled['modules'][number]
) {
	// The compiler numbers each expression after its arguments, so ordering the
	// calls by id and the source text by closing parenthesis pairs them up.
	const wrapped: Array<Extract<Expr, { kind: 'app' }>> = []
	const collect = (e: Expr) => {
		if (e.kind === 'app' && isWrapper(e.opcode)) wrapped.push(e)
		children(e).forEach(collect)
	}
	for (const d of mod.declarations) if (d.expr) collect(d.expr)
	wrapped.sort((a, b) => a.id - b.id)

	const found: Array<{
		wrapper: string
		expr: string
		end: number
		comment: string | null
	}> = []
	const code = codeOnly(source)
	for (const m of code.matchAll(/\b(Db|Tested|Untested)\s*\(/g)) {
		if (/\bdef\s+$/.test(code.slice(0, m.index))) continue
		let depth = 0
		let end = -1
		for (let i = m.index + m[0].length - 1; i < code.length; i++) {
			if (code[i] === '(') depth++
			else if (code[i] === ')' && --depth === 0) {
				end = i
				break
			}
		}
		if (end < 0)
			throw new Error(`${file}: unbalanced parentheses after ${m[1]}(`)
		const lineEnd = source.indexOf('\n', end)
		const rest = source.slice(end + 1, lineEnd < 0 ? undefined : lineEnd)
		found.push({
			wrapper: m[1],
			expr: source
				.slice(m.index + m[0].length, end)
				.trim()
				.replace(/\s*\n\s*/g, ' '),
			end,
			comment: /^\s*,?\s*\/\/\s*(.*?)\s*$/.exec(rest)?.[1] || null,
		})
	}
	found.sort((a, b) => a.end - b.end)

	const leaves = (e: Expr): Array<string> =>
		e.kind === 'str'
			? [e.value]
			: e.kind === 'name'
				? [e.name]
				: children(e).flatMap(leaves)
	if (found.length !== wrapped.length)
		throw new Error(
			`${file}: the compiler sees ${wrapped.length} guard calls and the source text has ${found.length}; write each guard as a direct call to Db, Tested or Untested`
		)
	return new Map(
		wrapped.map((call, i) => {
			const t = found[i]
			if (
				t.wrapper !== call.opcode ||
				leaves(call).some((l) => !t.expr.includes(l))
			)
				throw new Error(
					`${file}: could not match the guard \`${t.wrapper}(${t.expr})\` to the compiled spec`
				)
			return [call.id, t]
		})
	)
}

/** The source with comments and string contents blanked out, so offsets stay the same. */
function codeOnly(source: string) {
	return source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"/g, (m) =>
		m.startsWith('"')
			? `"${' '.repeat(m.length - 2)}"`
			: m.replace(/[^\n]/g, ' ')
	)
}
