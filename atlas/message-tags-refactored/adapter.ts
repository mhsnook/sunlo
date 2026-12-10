import type { Actor, Adapter } from 'state-atlas'
import current from '../message-tags/adapter.ts'

const ADMIN = 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0'
const MESSAGE = 'a71a5000-0000-4000-8000-000000000933'
const SLUG = 'state-atlas'
const GONE = 'a71a5000-0000-4000-8000-000000000931'
const NEW_LINK = 'a71a5000-0000-4000-8000-000000000932'
const admin: Actor = { name: 'admin', sub: ADMIN }

// The same database and the same statements as the current design, with
// one new statement: restoring a removed link. Linking an archived tag is
// an action here that the spec refuses, so its probe is dropped.
const [, restoreWhileLive] = current.probes ?? []

// An insert may create a row that is already archived or removed (answer
// 30), so the insert rows name those flags.
const [tagTable, linkTable] = current.tables ?? []
const tables = [
	{
		...tagTable,
		insert: {
			from: tagTable.insert?.from ?? {},
			row: { ...tagTable.insert?.row, archived: false },
		},
	},
	{
		...linkTable,
		insert: {
			from: linkTable.insert?.from ?? {},
			row: { ...linkTable.insert?.row, deleted: false },
		},
	},
]

export default {
	...current,
	tables,
	actions: {
		...current.actions,
		RestoreLinkAdmin: {
			as: () => admin,
			run: (db) =>
				db(`update message_tag_link set deleted = false where id = $1`, [GONE]),
		},
	},
	probes: [
		restoreWhileLive,
		{
			name: 'A link stamped in the future',
			intent: 'created_at is never later than server time (answer 29).',
			from: { tag: 'live', live: 'no', gone: 'no' },
			consequence:
				'The link sorts as the newest on the message for a day, ahead of every link written after it.',
			async run(step, db) {
				const out = await step(
					admin,
					'links the tag, stamped a day ahead of the server',
					`insert into message_tag_link (id, message_id, tag_slug, created_at) values ($1, $2, $3, now() + interval '1 day')`,
					[NEW_LINK, MESSAGE, SLUG]
				)
				const row = (
					await db.query(
						`select created_at > now() as ahead from message_tag_link where id = $1`,
						[NEW_LINK]
					)
				).rows[0]
				return !(out.ok && row?.ahead)
			},
		},
		{
			name: 'Change when a tag was created',
			intent: 'No update changes id or created_at (answer 13).',
			from: { tag: 'live', live: 'no', gone: 'no' },
			consequence: 'The tag reads as a year older than it is.',
			async run(step) {
				const out = await step(
					admin,
					'moves created_at on the tag back a year',
					`update message_tag set created_at = created_at - interval '1 year' where slug = $1`,
					[SLUG]
				)
				return !(out.ok && out.rows > 0)
			},
		},
	],
} satisfies Adapter
