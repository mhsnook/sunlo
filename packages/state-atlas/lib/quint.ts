// Parses and typechecks a Quint spec in this process, reads the state
// variable, the actions and their guards out of its IR, and builds evaluators
// that take one action from one state. Everything here runs on Quint's own
// TypeScript, so no step needs Java.

import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative } from 'node:path'
import type { Guard, SpecAction } from './spec.ts'

/**
 * The Quint release this package reads. The evaluator is reached through
 * Quint's internal modules, which change between releases, so the pin is
 * exact; lib/apalache.ts pins the Apalache that `--cross-check` pairs with it.
 */
export const QUINT_VERSION = '0.35.0'

// ---- Quint's IR, as much of it as the atlas reads ---------------------------

type Expr =
	| { id: bigint; kind: 'name'; name: string }
	| { id: bigint; kind: 'str'; value: string }
	| { id: bigint; kind: 'int' | 'bool'; value: unknown }
	| { id: bigint; kind: 'app'; opcode: string; args: Array<Expr> }
	| { id: bigint; kind: 'lambda'; params: Array<unknown>; expr: Expr }
	| { id: bigint; kind: 'let'; opdef: Decl; expr: Expr }

type Decl = {
	id: bigint
	kind: string
	name?: string
	qualifier?: string
	expr?: Expr
	type?: Type
}

type Type =
	| { kind: 'str' | 'int' | 'bool' }
	| { kind: 'const'; name: string }
	| {
			kind: 'rec'
			fields: { fields: Array<{ fieldName: string; fieldType: Type }> }
	  }
	| { kind: string }

type Module = { name: string; declarations: Array<Decl> }

type ErrorMessage = {
	explanation: string
	locs: Array<{ source: string; start: { line: number; col: number } }>
}

type Either<L, R> = {
	isLeft(): boolean
	value: L | R
	asyncChain<T>(f: (r: R) => Promise<Either<L, T>>): Promise<Either<L, T>>
}

type Typechecked = {
	modules: Array<Module>
	types: Map<bigint, { type: Type }>
	resolver: { table: unknown }
	defaultModuleName: { isJust(): boolean; unwrap(): string }
}

type Stage = { stage?: { errors?: Array<ErrorMessage> }; msg?: string }

type RuntimeValue = {
	toOrderedMap(): Map<string, RuntimeValue>
	toStr(): string
	toInt(): bigint
}

type Register = {
	name: string
	value: { isLeft(): boolean; isRight(): boolean; value: RuntimeValue }
}

type Evaluator = {
	ctx: {
		varStorage: {
			vars: { valueSeq(): Iterable<Register> }
			nextVars: { valueSeq(): Iterable<Register> }
			reset(): void
			clearCaches(): void
		}
	}
	evaluate(expr: Expr): {
		isLeft(): boolean
		value: { kind: string; value: unknown; message?: string }
	}
}

/** Quint's own modules, loaded from the installed package after checking its version. */
const quint = (() => {
	let loaded: ReturnType<typeof loadQuint> | null = null
	function loadQuint() {
		const require = createRequire(import.meta.url)
		let pkg: string
		try {
			pkg = require.resolve('@informalsystems/quint/package.json')
		} catch {
			throw new Error(
				'state-atlas reads specs with the @informalsystems/quint package, and it is not installed'
			)
		}
		const { version, bin } = JSON.parse(readFileSync(pkg, 'utf8')) as {
			version: string
			bin: { quint: string }
		}
		if (version !== QUINT_VERSION)
			throw new Error(
				`state-atlas reads Quint ${QUINT_VERSION}'s internal modules, but Quint ${version} is installed. Install Quint ${QUINT_VERSION}, or move the pin in lib/quint.ts and check that every feature's model.json comes out the same.`
			)
		const src = join(dirname(pkg), 'dist', 'src')
		const from = (path: string) => require(join(src, path))
		return {
			bin: join(dirname(pkg), bin.quint),
			cli: from('cliCommands.js') as {
				load(args: object): Promise<Either<Stage, unknown>>
				parse(s: unknown): Promise<Either<Stage, unknown>>
				typecheck(s: unknown): Promise<Either<Stage, Typechecked>>
			},
			toExpr: from('cliHelpers.js').toExpr as (
				prev: Typechecked,
				text: string
			) => Either<{ message: string }, Expr>,
			Evaluator: from('runtime/impl/evaluator.js').Evaluator as new (
				table: unknown,
				recorder: unknown,
				rng: unknown
			) => Evaluator,
			newTraceRecorder: from('runtime/trace.js').newTraceRecorder as (
				verbosity: number,
				rng: unknown,
				traces: number
			) => unknown,
			newRng: from('rng.js').newRng as (seed: number) => unknown,
			rv: from('runtime/impl/runtimeValue.js').rv as {
				mkRecord(entries: Iterable<[string, RuntimeValue]>): RuntimeValue
				mkStr(value: string): RuntimeValue
				mkInt(value: bigint): RuntimeValue
			},
			right: createRequire(pkg)('@sweet-monads/either').right as (
				v: RuntimeValue
			) => Register['value'],
		}
	}
	return () => (loaded ??= loadQuint())
})()

/** The `quint` command of the installed package, for `--cross-check`. */
export const quintBin = () => quint().bin

async function typecheck(file: string, main?: string): Promise<Typechecked> {
	const { cli } = quint()
	const result = await (
		await (await cli.load({ input: file, main, verbosity: 0 })).asyncChain(
			cli.parse
		)
	).asyncChain(cli.typecheck)
	if (result.isLeft()) {
		const stage = result.value as Stage
		const errors = (stage.stage?.errors ?? []).map((e) => {
			const at = e.locs[0]
			return `${at ? `${at.source}:${at.start.line + 1}:${at.start.col + 1}: ` : ''}${e.explanation}`
		})
		throw new Error(
			`quint could not read ${file}:\n${errors.join('\n') || stage.msg}`
		)
	}
	return result.value as Typechecked
}

const byId = (a: { id: bigint }, b: { id: bigint }) =>
	a.id < b.id ? -1 : a.id > b.id ? 1 : 0

// ---- reading the spec -------------------------------------------------------

export type StateVariable = {
	name: string
	fields: Array<{ name: string; type: 'str' | 'int' }>
}

export type QuintSpec = {
	state: StateVariable
	actions: Array<SpecAction>
}

/** Reads `file`, whose main module must be `module`. */
export async function readQuint(
	file: string,
	module: string
): Promise<QuintSpec> {
	const checked = await typecheck(file)
	const main = checked.defaultModuleName.isJust()
		? checked.defaultModuleName.unwrap()
		: basename(file, '.qnt')
	const mod = checked.modules.find((m) => m.name === main)
	if (!mod || mod.name !== module)
		throw new Error(
			`${file} has main module ${main}, but meta.json names ${module}`
		)
	const source = readFileSync(file, 'utf8')
	return {
		state: stateVariable(file, mod, checked.types),
		actions: actionsAndGuards(file, source, mod),
	}
}

function stateVariable(
	file: string,
	mod: Module,
	types: Typechecked['types']
): StateVariable {
	const vars = mod.declarations.filter((d) => d.kind === 'var')
	const shape =
		'one record variable with a field for each dimension in meta.json, such as `var s: { yesA: str, kindA: str }`'
	if (vars.length !== 1)
		throw new Error(
			`${file} declares ${vars.length} variables; the atlas reads ${shape}`
		)
	let type = types.get(vars[0].id)?.type
	// A type alias, such as `var s: State`, names a typedef in the same module.
	for (let hops = 0; type?.kind === 'const' && hops < 10; hops++) {
		const alias = (type as { name: string }).name
		type = mod.declarations.find(
			(d) => d.kind === 'typedef' && d.name === alias
		)?.type
	}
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

function children(e: Expr): Array<Expr> {
	if (e.kind === 'app') return e.args
	if (e.kind === 'lambda') return [e.expr]
	if (e.kind === 'let') return [...(e.opdef.expr ? [e.opdef.expr] : []), e.expr]
	return []
}

/** The definition an expression refers to, if it is a call or a bare name. */
const calls = (e: Expr) =>
	e.kind === 'app' ? e.opcode : e.kind === 'name' ? e.name : null

const WRAPPERS = { Db: 'db', Tested: 'tested', Untested: 'untested' } as const
type Wrapper = keyof typeof WRAPPERS
const isWrapper = (op: string): op is Wrapper => op in WRAPPERS

/**
 * What would give an action more than one next state. The evaluator picks
 * one of them at random, where TLC would follow each, so the graphs would be
 * wrong without any error.
 */
function choice(e: Expr): string | null {
	if (e.kind === 'let' && e.opdef.qualifier === 'nondet')
		return `nondet ${e.opdef.name}`
	if (e.kind === 'app' && e.opcode === 'actionAny') return 'any { … }'
	if (e.kind === 'app' && e.opcode === 'oneOf') return 'oneOf'
	return null
}

/**
 * The actions `Next` names, each with every guard it evaluates, including the
 * guards inside the definitions it calls. `Init` and every action must give
 * at most one next state.
 */
function actionsAndGuards(
	file: string,
	source: string,
	mod: Module
): Array<SpecAction> {
	const defs = new Map(
		mod.declarations
			.filter((d) => d.kind === 'def' && d.name && d.expr)
			.map((d) => [d.name!, d])
	)
	const isAction = (name: string | null) =>
		name !== null && defs.get(name)?.qualifier === 'action'

	for (const name of ['Init', 'Next'])
		if (!isAction(name)) throw new Error(`${file} has no \`action ${name}\``)
	const next = defs.get('Next')!.expr!
	const listed =
		next.kind === 'app' && next.opcode === 'actionAny' ? next.args : [next]
	const names = listed.map((e) => {
		const name = calls(e)
		if (!isAction(name) || (e.kind === 'app' && e.args.length > 0))
			throw new Error(
				`${file}: Next must be \`any { A, B, … }\`, naming each action without arguments`
			)
		return name!
	})
	const twice = names.find((n, i) => names.indexOf(n) !== i)
	if (twice) throw new Error(`${file}: Next names ${twice} twice`)

	const text = guardTexts(file, source, mod)
	const walk = (name: string, onGuard: (g: Guard) => void) => {
		const seen = new Set([name])
		const visit = (e: Expr) => {
			const chosen = choice(e)
			if (chosen)
				throw new Error(
					`${file}: ${name} uses ${chosen}, so it could have more than one next state. Write each choice as an action of its own, listed in Next.`
				)
			if (e.kind === 'app' && isWrapper(e.opcode)) {
				const t = text.get(e.id)!
				onGuard({ kind: WRAPPERS[e.opcode], expr: t.expr, comment: t.comment })
				return
			}
			const callee = calls(e)
			if (callee && defs.has(callee) && !seen.has(callee)) {
				seen.add(callee)
				visit(defs.get(callee)!.expr!)
			}
			children(e).forEach(visit)
		}
		visit(defs.get(name)!.expr!)
	}
	walk('Init', () => {})
	return names.map((name) => {
		const guards: Array<Guard> = []
		walk(name, (g) => guards.push(g))
		return { name, guards }
	})
}

/**
 * The source text of every `Db(…)`, `Tested(…)` and `Untested(…)` call, and the
 * `//` comment after it on the line where it closes, keyed by the id the
 * compiler gave the call.
 */
function guardTexts(file: string, source: string, mod: Module) {
	// The parser numbers each expression after its arguments, so ordering the
	// calls by id and the source text by closing parenthesis pairs them up.
	const wrapped: Array<Extract<Expr, { kind: 'app' }>> = []
	const collect = (e: Expr) => {
		if (e.kind === 'app' && isWrapper(e.opcode)) wrapped.push(e)
		children(e).forEach(collect)
	}
	for (const d of mod.declarations) if (d.expr) collect(d.expr)
	wrapped.sort(byId)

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
			`${file}: the parser sees ${wrapped.length} guard calls and the source text has ${found.length}; write each guard as a direct call to Db, Tested or Untested`
		)
	return new Map(
		wrapped.map((call, i) => {
			const t = found[i]
			if (
				t.wrapper !== call.opcode ||
				leaves(call).some((l) => !t.expr.includes(l))
			)
				throw new Error(
					`${file}: could not match the guard \`${t.wrapper}(${t.expr})\` to the parsed spec`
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

// ---- evaluating it ----------------------------------------------------------

export type Values = Record<string, string>

export type Stepper = {
	/** The state the action leads to from `from`, or null where it is not enabled. */
	step(action: string, from: Values): Values | null
	/** Whether the nullary definition `name`, such as an invariant, holds in `at`. */
	holds(name: string, at: Values): boolean
	/** The state `Init` gives. */
	init(): Values
}

/**
 * An evaluator for the spec with `Off` set to `off`. It reads a wrapper module
 * written into `workDir`, which instantiates the spec with that constant.
 */
export async function stepper(
	file: string,
	module: string,
	state: StateVariable,
	off: Array<string>,
	names: Array<string>,
	workDir: string
): Promise<Stepper> {
	const q = quint()
	await mkdir(workDir, { recursive: true })
	const wrapper = join(workDir, `off-${off.join('-') || 'none'}.qnt`)
	let path = relative(workDir, file)
		.replace(/\\/g, '/')
		.replace(/\.qnt$/, '')
	if (!path.startsWith('.')) path = `./${path}`
	await writeFile(
		wrapper,
		`module AtlasProbe {\n\timport ${module}(Off = Set(${off.map((o) => `"${o}"`).join(', ')})).* from "${path}"\n}\n`
	)
	const checked = await typecheck(wrapper, 'AtlasProbe')
	const rng = q.newRng(0)
	const ev = new q.Evaluator(
		checked.resolver.table,
		q.newTraceRecorder(0, rng, 1),
		rng
	)
	const parsed = (name: string) => {
		const e = q.toExpr(checked, name)
		if (e.isLeft())
			throw new Error(`${file}: ${(e.value as { message: string }).message}`)
		return e.value as Expr
	}
	// Building an expression makes the variable registers it reads, so build
	// each one before the first state is set.
	const exprs = new Map<string, Expr>()
	const prepare = (names: Array<string>) => {
		for (const name of names) exprs.set(name, parsed(name))
		for (const name of names) ev.evaluate(exprs.get(name)!)
	}
	prepare([...names, 'Init'])

	const vs = ev.ctx.varStorage
	const varName = [...vs.vars.valueSeq()].find((r) =>
		r.name.endsWith(`::${state.name}`)
	)?.name
	if (!varName)
		throw new Error(`${file}: the evaluator has no variable ${state.name}`)

	const toValue = (values: Values) =>
		q.rv.mkRecord(
			state.fields.map((f) => [
				f.name,
				f.type === 'int'
					? q.rv.mkInt(BigInt(values[f.name]))
					: q.rv.mkStr(values[f.name]),
			])
		)
	const fromValue = (value: RuntimeValue): Values => {
		const record = value.toOrderedMap()
		return Object.fromEntries(
			state.fields.map((f) => {
				const v = record.get(f.name)!
				return [f.name, f.type === 'int' ? String(v.toInt()) : v.toStr()]
			})
		)
	}
	// Clears the next state too, and the values the evaluator cached for the last one.
	const set = (values: Values | null) => {
		vs.reset()
		if (values) {
			const value = q.right(toValue(values))
			for (const r of vs.vars.valueSeq())
				if (r.name === varName) r.value = value
		}
		vs.clearCaches()
	}
	const run = (name: string, at: Values | null) => {
		set(at)
		const out = ev.evaluate(exprs.get(name)!)
		if (out.isLeft())
			throw new Error(
				`${file}: evaluating ${name}${at ? ` from ${JSON.stringify(at)}` : ''} failed: ${out.value.message ?? JSON.stringify(out.value, (_k, v) => (typeof v === 'bigint' ? String(v) : v))}`
			)
		if (out.value.kind !== 'bool')
			throw new Error(`${file}: ${name} is not a boolean`)
		return out.value.value === true
	}
	const next = (name: string, at: Values | null) => {
		if (!run(name, at)) return null
		const reg = [...vs.nextVars.valueSeq()].find((r) => r.name === varName)
		if (!reg || reg.value.isLeft())
			throw new Error(
				`${file}: ${name} is enabled but does not assign ${state.name}'`
			)
		return fromValue(reg.value.value)
	}

	return {
		step: (action, from) => next(action, from),
		holds: (name, at) => {
			if (!exprs.has(name)) prepare([name])
			return run(name, at)
		},
		init: () => {
			const st = next('Init', null)
			if (!st) throw new Error(`${file}: Init is not enabled`)
			return st
		},
	}
}
