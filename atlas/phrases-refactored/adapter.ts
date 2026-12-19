import type { Adapter, Actor } from 'state-atlas'
import current from '../phrases/adapter.ts'

// The same database and the same statements as the current design. An admin
// putting a phrase back into draft is an action here, so it moves out of the
// list of things that should do nothing. Removing a phrase is the
// public-content model's, so the actions and attempts about it, and the race
// between removing and confirming, are left out, and the phrase is always
// live here.
const without = <T>(rows: Record<string, T>, names: Array<string>) =>
	Object.fromEntries(
		Object.entries(rows).filter(([name]) => !names.includes(name))
	)
const { UndraftAdmin } = current.offSpec
const offSpec = without(current.offSpec, [
	'UndraftAdmin',
	'ArchiveB',
	'ArchiveOwnA',
	'UnarchiveOwnA',
	'EraseA',
	'EraseAdmin',
])
const actions = without(current.actions, ['ArchiveAdmin', 'UnarchiveAdmin'])

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const ADMIN = 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0'
const PH = 'a71a5000-0000-4000-8000-000000000201'
const LANG = 'kok'
const TEXT = 'State atlas phrase'
const FLUENT = JSON.stringify([{ lang: LANG, level: 'fluent' }])
const from = {
	ph: 'draft',
	fluentA: 'no',
	kindB: 'member',
	fluentB: 'no',
}

export default {
	database: current.database,
	describe: current.describe,
	stage: (db, st) => current.stage(db, { ...st, arch: 'no' }),
	async read(db, before) {
		const { arch: _, ...after } = await current.read(db, before)
		return after
	},
	actions: { ...actions, UndraftAdmin },
	offSpec,
	tables: [
		{
			table: 'phrase',
			actor: { name: 'A', sub: A },
			insert: {
				from: { ...from, ph: 'none' },
				// An insert may create a phrase that is already archived.
				row: {
					id: PH,
					lang: LANG,
					text: TEXT,
					only_reverse: false,
					draft: true,
					archived: false,
					added_by: A,
				},
			},
		},
		{
			table: 'phrase',
			actor: { name: 'A', sub: A },
			update: { from, where: { id: PH }, declared: [] },
		},
		{
			table: 'phrase',
			actor: { name: 'admin', sub: ADMIN },
			// Everything but id, created_at, updated_at and only_reverse.
			update: {
				from,
				where: { id: PH },
				declared: [
					'text',
					'added_by',
					'lang',
					'text_script',
					'archived',
					'draft',
				],
			},
		},
	],
	probes: [
		...current.probes.filter(
			(p) => p.name === 'Confirm a phrase that is not a draft'
		),
		{
			name: 'Declare fluency as a guest, sign up, then confirm',
			intent:
				'A guest may declare a language, and the declaration counts once they sign up.',
			from: { ...from, kindB: 'guest' },
			consequence:
				'B could not confirm the draft with a language declared as a guest.',
			async run(step) {
				const guest: Actor = { name: 'B', sub: B, anonymous: true }
				const declared = await step(
					guest,
					'sets the phrase language to fluent in their profile while still a guest',
					`update user_profile set languages_known = $2::jsonb where uid = $1`,
					[B, FLUENT]
				)
				if (!declared.ok) return false
				// Signing up converts the anonymous account in place: same uid, is_anonymous false.
				const confirmed = await step(
					{ name: 'B', sub: B },
					'signs up, then confirms the draft',
					`select confirm_draft_phrase($1)`,
					[PH]
				)
				return confirmed.ok
			},
		},
	],
} satisfies Adapter
