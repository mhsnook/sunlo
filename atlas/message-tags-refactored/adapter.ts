import type { Actor, Adapter, State } from 'state-atlas'
import current from '../message-tags/adapter.ts'

const ADMIN = 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0'
const MESSAGE = 'a71a5000-0000-4000-8000-000000000933'
const SLUG = 'state-atlas'
const LIVE = 'a71a5000-0000-4000-8000-000000000930'
const NEW_LINK = 'a71a5000-0000-4000-8000-000000000932'
const admin: Actor = { name: 'admin', sub: ADMIN }

const at = (over: State = {}): State => ({ tag: 'live', link: 'no', ...over })

// The current adapter's states, which also say whether a removed link exists.
const today = (st: State): State => ({
	tag: st.tag,
	live: st.link,
	gone: 'no',
})

// The same database and statements as the current design, except that
// removing a link deletes it. Linking an archived tag is an action here
// that the spec refuses, so its probe is dropped.
const {
	CreateTagB,
	ArchiveTagB,
	AttachB,
	DetachB,
	EraseTagAdmin,
	MoveLinkAdmin,
} = current.offSpec!
const [tagTable, linkTable] = current.tables!

export default {
	...current,
	stage: (db, st) => current.stage(db, today(st)),
	// A row marked deleted reads as absent, as the app shows it.
	async read(db, before) {
		const st = await current.read(db, today(before))
		return { tag: st.tag, link: st.live }
	},
	actions: {
		CreateTagAdmin: current.actions.CreateTagAdmin,
		ArchiveTagAdmin: current.actions.ArchiveTagAdmin,
		RestoreTagAdmin: current.actions.RestoreTagAdmin,
		AttachAdmin: current.actions.AttachAdmin,
		DetachAdmin: {
			as: () => admin,
			run: (db) =>
				db(
					`delete from message_tag_link where message_id = $1 and tag_slug = $2`,
					[MESSAGE, SLUG]
				),
		},
	},
	offSpec: {
		CreateTagB,
		ArchiveTagB,
		AttachB,
		DetachB: { ...DetachB, intent: 'Only an admin removes a tag link.' },
		// Today's detach: mark the link deleted.
		FlagLinkAdmin: {
			intent: 'Nobody updates a link: removing one deletes it.',
			as: () => admin,
			run: (db) =>
				db(`update message_tag_link set deleted = true where id = $1`, [LIVE]),
		},
		EraseTagAdmin,
		MoveLinkAdmin: {
			...MoveLinkAdmin,
			intent: 'Nobody updates a link: removing one deletes it.',
		},
	},
	tables: [
		{
			...tagTable,
			// An insert may create a tag that is already archived (answer 30).
			insert: {
				from: at({ tag: 'none' }),
				row: { ...tagTable.insert?.row, archived: false },
			},
			update: { ...tagTable.update!, from: at() },
		},
		{
			...linkTable,
			insert: { ...linkTable.insert!, from: at() },
			// Removing a link deletes it.
			deletes: true,
			// The app never updates a link.
			update: { ...linkTable.update!, from: at({ link: 'yes' }), declared: [] },
		},
	],
	probes: [
		{
			name: 'A link stamped in the future',
			intent: 'created_at is never later than server time (answer 29).',
			from: at(),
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
			from: at(),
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
