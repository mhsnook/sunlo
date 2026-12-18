import type { Adapter } from 'state-atlas'
import current from '../translations/adapter.ts'

// The same database and the same statements as the current design. Today no
// column records who archived a translation, so an archived row reads as
// adminArchived only when it was staged that way.
const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const PH = 'a71a5000-0000-4000-8000-000000000301'
const TR_A = 'a71a5000-0000-4000-8000-000000000302'

const [table] = current.tables

export default {
	...current,

	async stage(db, st) {
		await current.stage(db, {
			...st,
			trA: st.trA === 'adminArchived' ? 'archived' : st.trA,
		})
	},

	async read(db, before) {
		const after = await current.read(db, {
			...before,
			trA: before.trA === 'adminArchived' ? 'archived' : before.trA,
		})
		return {
			...after,
			trA:
				after.trA === 'archived' && before.trA === 'adminArchived'
					? 'adminArchived'
					: after.trA,
		}
	},

	tables: [
		{
			...table,
			// An insert may create a translation that is already archived.
			insert: {
				from: table.insert.from,
				row: {
					id: TR_A,
					phrase_id: PH,
					lang: 'eng',
					text: 'State atlas translation by A',
					archived: false,
					added_by: A,
				},
			},
		},
	],
} satisfies Adapter
