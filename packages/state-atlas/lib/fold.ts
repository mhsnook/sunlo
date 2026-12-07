// Folds what the model checker proved and what the database did into one
// file per feature for the explorer, and a short summary that can be
// committed and compared between branches.

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { specHash, type Observed } from './hammer.ts'
import { lattice } from './lattice.ts'

type Card = {
	c: string
	title: string
	body: string
	state?: number
	go?: string
}
type Recipe = {
	title: string
	steps: { who: string; what: string; outcome: string }[]
}
type OffMove = Observed['offSpec'][number]['moves'][number]

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const plural = (n: number, one: string, many = one + 's') =>
	`${n} ${n === 1 ? one : many}`

type Shape = {
	total: number
	counts: Record<string, number>
	actions: Array<{ guards: Array<{ kind: string }> }>
}

function shapeOf(m: Shape) {
	const guards = m.actions.flatMap((a) => a.guards)
	const app = guards.filter((g) => g.kind !== 'db').length
	return `${m.total} states, ${m.counts.ok + m.counts.bad} reachable, ${plural(m.actions.length, 'action')}, ${plural(guards.length, 'guard')}${app ? ` (${app} only in the app)` : ' (all in the database)'}`
}

/** Each (from, to, action) triple of a flat edge list, as "from/action". */
function edgeKeys(flat: number[]) {
	const keys = new Set<string>()
	for (let i = 0; i < flat.length; i += 3) keys.add(`${flat[i]}/${flat[i + 2]}`)
	return keys
}

/**
 * A hash of everything `fold` reads from the model to write results.json. Two
 * models with the same hash give the same results.json from the same
 * observations, whatever language the spec is written in.
 */
function modelHash(model: {
	title: string
	total: number
	dims: unknown
	init: number
	classes: Array<string>
	cls: string
	invViol: Array<number>
	invariants: Array<{ name: string; holds: boolean; brokenAt: string | null }>
	actions: Array<{
		name: string
		guards: Array<{ kind: string; says: string }>
	}>
	universeEdges: Array<number>
	universeDbEdges: Array<number>
}) {
	return createHash('sha1')
		.update(
			JSON.stringify([
				model.title,
				model.total,
				model.dims,
				model.init,
				model.classes,
				model.cls,
				model.invViol,
				model.invariants.map((i) => [i.name, i.holds, i.brokenAt]),
				model.actions.map((a) => [
					a.name,
					a.guards.map((g) => [g.kind, g.says]),
				]),
				model.universeEdges,
				model.universeDbEdges,
			])
		)
		.digest('hex')
}

async function readResults(file: string) {
	if (!existsSync(file)) return null
	try {
		return JSON.parse(await readFile(file, 'utf8')) as {
			model?: string
			database: unknown
		}
	} catch {
		return null
	}
}

export async function fold(name: string, featureDir: string, outDir: string) {
	const model = JSON.parse(
		await readFile(join(outDir, `${name}.model.json`), 'utf8')
	)
	const observedPath = join(outDir, `${name}.observed.json`)
	const stored: Observed | null = existsSync(observedPath)
		? JSON.parse(await readFile(observedPath, 'utf8'))
		: null
	const spec = specHash(model)
	const observed =
		stored?.spec === spec || stored?.spec === model.legacySpec ? stored : null
	if (observed && observed.spec !== spec) {
		observed.spec = spec
		await writeFile(observedPath, JSON.stringify(observed))
	}
	const { decode } = lattice(model.dims)
	const init = decode(model.init)
	const show = (s: number) => {
		const st = decode(s)
		const parts = model.dims
			.filter((d: { name: string }) => st[d.name] !== init[d.name])
			.map((d: { name: string }) => `${d.name} ${st[d.name]}`)
		return parts.length ? parts.join(', ') : 'the starting state'
	}

	const CLASSES: string[] = [...model.classes, 'breach']
	const cls: number[] = [...model.cls].map(Number)
	const reached: Record<number, Recipe> = {}
	const cards: Card[] = []
	const findings: { kind: string; title: string }[] = []
	const held: string[] = []
	const { encode } = lattice(model.dims)
	let reallyReached: number[] = []

	// What can really happen: the spec's own steps as the database allows them,
	// plus every step the database accepted that the spec has no name for.
	type Hop = { to: number; what: string; named: boolean }
	const hops = new Map<number, Hop[]>()
	const hop = (from: number, to: number, what: string, named = false) => {
		if (from === to) return
		if (!hops.has(from)) hops.set(from, [])
		hops.get(from)!.push({ to, what, named })
	}
	for (let i = 0; i < model.universeDbEdges.length; i += 3)
		hop(
			model.universeDbEdges[i],
			model.universeDbEdges[i + 1],
			model.actions[model.universeDbEdges[i + 2]].name,
			true
		)

	const oldPath = join(outDir, `${model.replaces}.model.json`)
	if (model.replaces && existsSync(oldPath)) {
		const old = JSON.parse(await readFile(oldPath, 'utf8'))
		cards.push({
			c: 'ok',
			title: `Redesign of ${model.replaces}`,
			body: `Current design: ${shapeOf(old)}. This design: ${shapeOf(model)}.`,
		})
	}

	if (observed) {
		const q = observed.sequential
		const off = q.trials - q.agree
		cards.push({
			c: 'ok',
			title: `${q.agree} of ${q.trials} attempts behave exactly as specified`,
			body: `Every action was sent to Postgres from every state the database can hold, as the person it belongs to and under row-level security. ${q.refused} were refused and ${q.accepted} accepted.${off ? '' : ' For the named actions, taken one at a time, the spec and the database agree.'}`,
		})
		for (const [list, title, what] of [
			[q.breaches, 'The database allows what the spec forbids', 'accepted'],
			[
				q.overStrict,
				'The database forbids what the spec allows',
				'refused or ignored',
			],
			[
				q.wrongTarget,
				'The database and the spec disagree on the result',
				'accepted, with a different result',
			],
		] as const) {
			if (!list.length) continue
			const byAction = new Map<string, number>()
			for (const t of list)
				byAction.set(t.action, (byAction.get(t.action) ?? 0) + 1)
			const eg = list[0]
			cards.push({
				c: 'breach',
				title: `${title}: ${plural(list.length, 'attempt')}`,
				body: `${[...byAction].map(([a, n]) => `${a} (${n})`).join(', ')}. For example ${eg.action} from ${esc(show(eg.from))} was ${what}${eg.refusal ? `: ${esc(eg.refusal)}` : ''}. Either the spec or the database is wrong about this.`,
				state: eg.observed ?? eg.from,
				go: 'Show the example',
			})
			findings.push({
				kind: 'disagreement',
				title: `${title}: ${[...byAction.keys()].join(', ')}`,
			})
			for (const t of list)
				if (t.observed !== null)
					hop(t.from, t.observed, `${t.action}, which the spec forbids here`)
		}

		for (const r of observed.offSpec)
			for (let i = 0; i < r.edges.length; i += 2)
				hop(r.edges[i], r.edges[i + 1], r.name)
		for (const f of observed.columns)
			if (f.result === 'kept' && f.moved)
				hop(
					encode(f.from!),
					encode(f.after!),
					`${f.op} on ${f.table}${f.column ? ` with ${f.column} = ${f.sent}` : ''}`
				)
		for (const p of observed.probes) if (!p.held) hop(p.from, p.state, p.name)
		for (const r of observed.races)
			if (!r.held) hop(model.init, r.state, `Race: ${r.title}`)

		const via = new Map<number, { from: number; hop: Hop } | null>([
			[model.init, null],
		])
		const queue = [model.init]
		for (let s = queue.shift(); s !== undefined; s = queue.shift())
			for (const h of hops.get(s) ?? [])
				if (!via.has(h.to)) {
					via.set(h.to, { from: s, hop: h })
					queue.push(h.to)
				}
		const real = (s: number) => via.has(s)
		reallyReached = [...via.keys()]
		// The database is supposed to keep these out by itself. States behind app guards are expected to be open to a direct request.
		for (const s of via.keys()) {
			if (!['dbwall', 'nopath', 'db'].includes(model.classes[cls[s]])) continue
			cls[s] = CLASSES.indexOf('breach')
			const steps: Recipe['steps'] = []
			for (let at = via.get(s); at; at = via.get(at.from))
				steps.unshift({
					who: '',
					what: at.hop.what,
					outcome: at.hop.named
						? 'as specified'
						: 'accepted, though the spec has no such step',
				})
			reached[s] = { title: 'A path the database accepts, step by step', steps }
		}

		// Attempts the app's own guards are meant to stop, which the database accepted.
		const withApp = edgeKeys(model.universeEdges)
		const leaky = new Map<number, number>()
		for (const key of edgeKeys(model.universeDbEdges)) {
			const [from, a] = key.split('/').map(Number)
			if (!withApp.has(key) && real(from)) leaky.set(a, (leaky.get(a) ?? 0) + 1)
		}
		if (leaky.size) {
			const lines = [...leaky].map(([a, n]) => {
				const action = model.actions[a]
				const says = action.guards
					.filter((g: { kind: string }) => g.kind !== 'db')
					.map((g: { says: string }) => g.says)
				return `<b>${action.name}</b> from ${plural(n, 'state')}: ${esc(says.join(' '))}`
			})
			cards.push({
				c: 'untested',
				title: `${plural(
					[...leaky.values()].reduce((a, b) => a + b, 0),
					'step'
				)} are stopped only by the app`,
				body: `Sent straight to the database, each was accepted. ${lines.join(' ')}`,
			})
			findings.push({
				kind: 'app-only wall',
				title: `${[...leaky.keys()].map((a) => model.actions[a].name).join(', ')}: stopped only by the app`,
			})
		}

		for (const r of observed.offSpec) {
			let changed = 0
			for (let i = 0; i < r.edges.length; i += 2)
				if (real(r.edges[i])) changed++
			if (!changed) {
				held.push(
					r.changed
						? `${r.intent} (accepted only from states nothing leads to)`
						: r.intent
				)
				continue
			}
			const eg: OffMove = r.moves.find((m) => real(m.from)) ?? r.moves[0]
			cards.push({
				c: 'breach',
				title: `Not enforced: ${r.intent}`,
				body: `<code>${r.name}</code> is not an action the app has, and the database accepted it from ${plural(changed, 'state')} that can really occur. It moves ${r.moves
					.slice(0, 3)
					.map((m) => esc(m.change))
					.join('; ')}.`,
				state: eg.to,
				go: 'Show where it lands',
			})
			findings.push({
				kind: 'unnamed action accepted',
				title: `${r.name}: ${r.intent}`,
			})
		}

		const kept = observed.columns.filter((f) => f.result === 'kept')
		for (const table of new Set(kept.map((f) => f.table))) {
			const rows = kept.filter((f) => f.table === table)
			const byColumn = new Map<string, string[]>()
			for (const f of rows)
				byColumn.set(f.column ?? 'the whole row', [
					...(byColumn.get(f.column ?? 'the whole row') ?? []),
					f.op,
				])
			const list = [...byColumn].map(
				([col, ops]) => `<b>${col}</b> on ${ops.join(' and ')}`
			)
			const moved = rows.find((f) => f.moved)
			cards.push({
				c: 'breach',
				title: `${table}: a client can write ${plural(byColumn.size, 'thing')} no action sends`,
				body: `${list.join(', ')}. Each was sent with a value the app never sends, and the database stored it.`,
				...(moved
					? {
							state: encode(moved.after!),
							go: `Show where ${moved.column ?? 'the delete'} lands`,
						}
					: {}),
			})
			findings.push({
				kind: 'undeclared write',
				title: `${table}: ${[...byColumn].map(([col, ops]) => `${col} on ${ops.join('/')}`).join(', ')}`,
			})
		}
		const stopped = observed.columns.length - kept.length
		if (stopped)
			held.push(
				`${plural(stopped, 'undeclared column write')} refused or overridden by the server`
			)

		for (const p of observed.probes) {
			if (p.held) {
				held.push(p.name)
				continue
			}
			const steps: string[] = []
			for (const st of p.steps) {
				const line = `${st.who} ${esc(st.what)}: <b>${esc(st.outcome)}</b>`
				const last = steps.at(-1)
				if (last?.startsWith(line))
					steps[steps.length - 1] =
						`${line} (×${Number(/\(×(\d+)\)$/.exec(last)?.[1] ?? 1) + 1})`
				else steps.push(line)
			}
			cards.push({
				c: 'breach',
				title: p.name,
				body: `Intent: ${esc(p.intent)} ${steps.join('. ')}. ${esc(p.consequence ?? '')}`,
				state: p.state,
				go: 'Show the state afterwards',
			})
			findings.push({ kind: 'probe', title: p.name })
		}
		for (const r of observed.races) {
			if (r.held) {
				held.push(`Race: ${r.title}`)
				continue
			}
			cards.push({
				c: 'breach',
				title: `Race: ${r.title}`,
				body: `${esc(r.order)}. ${Object.entries(r.outcomes)
					.map(([k, v]) => `${esc(k)} <b>${esc(v)}</b>`)
					.join(
						'; '
					)}. ${esc(r.consequence ?? '')} Reproduced with separate connections.`,
				state: r.state,
				go: 'Show the state the race lands in',
			})
			findings.push({ kind: 'race', title: r.title })
		}
		if (held.length)
			cards.push({
				c: 'dbwall',
				title: `${plural(held.length, 'other attack')} got nowhere`,
				body: held.map((h) => esc(h.replace(/\.$/, ''))).join('. ') + '.',
			})
	}

	const counts = Object.fromEntries(
		CLASSES.map((c, i) => [c, cls.filter((x) => x === i).length])
	)
	const messages = observed ? Object.keys(observed.sequential.refusals) : []
	const actionIndex = new Map<string, number>(
		model.actions.map((a: { name: string }, i: number) => [a.name, i])
	)
	const refusedBy: Record<string, number> = {}
	if (observed)
		for (const [key, message] of Object.entries(
			observed.sequential.refusedBy
		)) {
			const [from, action] = key.split('/')
			refusedBy[`${from}/${actionIndex.get(action)}`] =
				messages.indexOf(message)
		}

	const { universeEdges: _a, universeDbEdges: _b, ...rest } = model
	await writeFile(
		join(outDir, `${name}.json`),
		JSON.stringify({
			...rest,
			classes: CLASSES,
			cls: cls.join(''),
			counts,
			cards,
			reached,
			...(observed
				? {
						observed: {
							trials: observed.sequential.trials,
							agree: observed.sequential.agree,
							messages,
							refusedBy,
						},
					}
				: {}),
		})
	)

	const summary = {
		feature: name,
		title: model.title,
		model: modelHash(model),
		states: { total: model.total, ...counts },
		invariants: model.invariants.map(
			(
				i: { name: string; holds: boolean; brokenAt: string | null },
				bit: number
			) => ({
				name: i.name,
				holds: i.holds,
				reliesOn: i.holds
					? ((
							{
								noUntested: 'an untested app guard',
								noApp: 'a tested app guard',
								nothing: 'the database',
							} as Record<string, string>
						)[i.brokenAt ?? ''] ?? 'no action being able to break it')
					: null,
				brokenOnDatabase: reallyReached.filter(
					(s) => model.invViol[s] & (1 << bit)
				).length,
			})
		),
		database: observed
			? {
					attempts: observed.sequential.trials,
					matchSpec: observed.sequential.agree,
					unnamedActions: observed.offSpec.length,
					columnWrites: observed.columns.length,
					probes: observed.probes.length,
					races: observed.races.length,
				}
			: null,
		findings,
		held,
	}
	// results.json is committed, and .out/ is not: on a fresh checkout there
	// are no observations. Then a results.json that holds database findings is
	// left as it is, and only checked against the model.
	const resultsPath = join(featureDir, 'results.json')
	const committed = observed ? null : await readResults(resultsPath)
	if (committed?.database) {
		if (committed.model === summary.model)
			console.log(
				`  ${name}: results.json unchanged. There are no database observations for this spec in ${outDir}, and the model is the one its database findings were folded with.`
			)
		else
			console.log(
				`  ${name}: results.json NOT updated. It holds database findings, there are no observations for this spec in ${outDir}${stored ? ' (the spec changed since the last hammer)' : ''}, and the model differs from the one those findings were folded with. Run "atlas hammer ${name}" against a database to bring it up to date.`
			)
	} else {
		if (stored && !observed)
			console.log(
				`  ${name}: the spec changed since the database was last hammered, so those results are left out; run "atlas hammer ${name}"`
			)
		await writeFile(resultsPath, JSON.stringify(summary, null, '\t') + '\n')
	}

	const index: Array<{
		key: string
		title: string
		label: string
		replaces: string | null
	}> = []
	for (const f of (await readdir(outDir))
		.filter((x) => x.endsWith('.model.json'))
		.toSorted()) {
		const m = JSON.parse(await readFile(join(outDir, f), 'utf8'))
		index.push({
			key: f.replace('.model.json', ''),
			title: m.title,
			label: m.label ?? f.replace('.model.json', ''),
			replaces: m.replaces ?? null,
		})
	}
	// A redesign sits right after the feature it replaces.
	index.sort(
		(a, b) =>
			(a.replaces ?? a.key).localeCompare(b.replaces ?? b.key) ||
			Number(!!a.replaces) - Number(!!b.replaces)
	)
	await writeFile(join(outDir, 'index.json'), JSON.stringify(index))
	return summary
}
