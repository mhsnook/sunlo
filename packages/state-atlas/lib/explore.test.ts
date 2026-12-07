import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { explore } from './explore.ts'
import { loadSpec } from './spec.ts'
import type { Meta } from './types.ts'

const LAMP = `module Lamp {
	const Off: Set[str]
	type State = { on: str, kind: str }
	var s: State
	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p
	val DBOk = true
	action Init = s' = { on: "no", kind: "guest" }
	action SignUp = all {
		s.kind == "guest",
		s' = { ...s, kind: "member" },
	}
	action TurnOn = all {
		Db(s.kind == "member"), // Guests cannot turn it on.
		s' = { ...s, on: "yes" },
	}
	action Next = any { SignUp, TurnOn }
	val GuestsOff = s.kind == "guest" implies s.on == "no"
}
`

// A state's index is on * 2 + kind: 0 off guest, 1 off member, 2 on guest, 3 on member.
const META: Meta = {
	module: 'Lamp',
	title: 'A lamp',
	init: { on: 'no', kind: 'guest' },
	dims: [
		{ name: 'on', values: ['no', 'yes'], about: '' },
		{ name: 'kind', values: ['guest', 'member'], about: '' },
	],
	constraints: [],
	invariants: [{ name: 'GuestsOff', says: '' }],
	guards: {},
}

async function feature(spec: string, meta: Meta = META) {
	const dir = await mkdtemp(join(tmpdir(), 'atlas-test-'))
	await writeFile(join(dir, `${meta.module}.qnt`), spec)
	return { dir, load: () => loadSpec(dir, meta) }
}

describe('explore', () => {
	it('takes every action from every state, with each defense switched off', async () => {
		const { dir, load } = await feature(LAMP)
		const spec = await load()
		expect(spec.actions).toEqual([
			{ name: 'SignUp', guards: [] },
			{
				name: 'TurnOn',
				guards: [
					{
						kind: 'db',
						expr: 's.kind == "member"',
						comment: 'Guests cannot turn it on.',
					},
				],
			},
		])
		const runs = Object.fromEntries(
			(await explore(spec, META, join(dir, 'work'))).map((r) => [r.name, r])
		)
		expect(Object.keys(runs)).toEqual([
			'full',
			'noUntested',
			'noApp',
			'noDb',
			'nothing',
			'universe',
			'universeDb',
			'bad-GuestsOff',
		])
		expect(runs.full.graph.edges).toEqual([
			[0, 1, 'SignUp'],
			[1, 3, 'TurnOn'],
		])
		expect(runs.full.violated).toEqual([])
		expect([...runs.noDb.graph.states].toSorted()).toEqual([0, 1, 2, 3])
		expect(runs.noDb.graph.edges).toContainEqual([0, 2, 'TurnOn'])
		expect([...runs['bad-GuestsOff'].graph.states]).toEqual([2])
		// From every state the tables allow, not only those reachable from Init.
		expect(runs.universe.graph.edges).toContainEqual([2, 3, 'SignUp'])
	})

	it('refuses an action with a nondeterministic choice', async () => {
		const { load } = await feature(
			LAMP.replace(
				`action SignUp = all {
		s.kind == "guest",
		s' = { ...s, kind: "member" },
	}`,
				`action SignUp = {
		nondet k = Set("guest", "member").oneOf()
		s' = { ...s, kind: k }
	}`
			)
		)
		await expect(load()).rejects.toThrow(/SignUp uses nondet k/)
	})

	it('refuses an action that holds an any { … } of its own', async () => {
		const { load } = await feature(
			LAMP.replace(
				`s' = { ...s, on: "yes" },`,
				`any { s' = { ...s, on: "yes" }, s' = { ...s, on: "no" } },`
			)
		)
		await expect(load()).rejects.toThrow(/TurnOn uses any \{ … \}/)
	})

	it('evaluates no action from a state that no run reaches', async () => {
		// "on guest" breaks DBOk and no action leads to it, so TLC never steps
		// from it, and Strange's next state there is outside the lattice.
		const spec = LAMP.replace(
			'val DBOk = true',
			'val DBOk = not(s.on == "yes" and s.kind == "guest")'
		)
			.replace(
				`Db(s.kind == "member"), // Guests cannot turn it on.`,
				`s.kind == "member",`
			)
			.replace(
				'action Next = any { SignUp, TurnOn }',
				`action Strange = all {
		s.on == "yes" and s.kind == "guest",
		s' = { ...s, kind: "alien" },
	}
	action Next = any { SignUp, TurnOn, Strange }`
			)
		const { dir, load } = await feature(spec)
		const runs = await explore(await load(), META, join(dir, 'work'))
		expect(runs.find((r) => r.name === 'nothing')!.graph.states).toEqual(
			new Set([0, 1, 3])
		)
	})

	it('refuses an Init that is not meta.json’s init', async () => {
		const meta = { ...META, init: { on: 'no', kind: 'member' } }
		const { dir, load } = await feature(LAMP, meta)
		await expect(
			explore(await load(), meta, join(dir, 'work'))
		).rejects.toThrow(/Init gives .*meta\.json's init is/)
	})

	it('names the line and column of a syntax error', async () => {
		const { load } = await feature(
			LAMP.replace('val DBOk = true', 'val DBOk =')
		)
		await expect(load()).rejects.toThrow(/Lamp\.qnt:\d+:\d+: /)
	})
})
