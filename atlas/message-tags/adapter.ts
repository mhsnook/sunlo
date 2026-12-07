import type { Adapter, Actor, State } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const ADMIN = 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0'
// A message of the model's own: seeded messages get random ids.
const MESSAGE = 'a71a5000-0000-4000-8000-000000000933'
const SLUG = 'state-atlas'
const LIVE = 'a71a5000-0000-4000-8000-000000000930'
const GONE = 'a71a5000-0000-4000-8000-000000000931'
const NEW_LINK = 'a71a5000-0000-4000-8000-000000000932'

const admin: Actor = { name: 'admin', sub: ADMIN }
const memberB: Actor = { name: 'B', sub: B }
const asAdmin = () => admin
const asB = () => memberB

const at = (over: State = {}): State => ({
	tag: 'live',
	live: 'no',
	gone: 'no',
	...over,
})

const CREATE_TAG = `insert into message_tag (slug, label, description, sort_order) values ($1, 'State atlas', null, 999)`
const SET_ARCHIVED = `update message_tag set archived = $2 where slug = $1`
const ATTACH = `insert into message_tag_link (id, message_id, tag_slug) values ($1, $2, $3)`
const DETACH = `update message_tag_link set deleted = true where id in ($1)`

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	async stage(db, st) {
		await db.withoutTriggers(async () => {
			await db.query(`insert into message (id) values ($1)`, [MESSAGE])
			if (st.tag === 'none') return
			await db.query(
				`insert into message_tag (slug, label, sort_order, archived) values ($1, 'State atlas', 999, $2)`,
				[SLUG, st.tag === 'archived']
			)
			for (const [row, deleted, on] of [
				[LIVE, false, st.live === 'yes'],
				[GONE, true, st.gone === 'yes'],
			] as const)
				if (on)
					await db.query(
						`insert into message_tag_link (id, message_id, tag_slug, deleted) values ($1, $2, $3, $4)`,
						[row, MESSAGE, SLUG, deleted]
					)
		})
	},

	async read(db, before) {
		const tag = (
			await db.query(`select archived from message_tag where slug = $1`, [SLUG])
		).rows[0]
		const links = (
			await db.query(
				`select message_id, deleted from message_tag_link where tag_slug = $1`,
				[SLUG]
			)
		).rows
		if (links.some((l) => l.message_id !== MESSAGE))
			throw new Error('a link to a message the model does not follow')
		if (links.filter((l) => !l.deleted).length > 1)
			throw new Error('the model follows one live link, and there are several')
		return {
			...before,
			tag: !tag ? 'none' : tag.archived ? 'archived' : 'live',
			live: links.some((l) => !l.deleted) ? 'yes' : 'no',
			gone: links.some((l) => l.deleted) ? 'yes' : 'no',
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		CreateTagAdmin: { as: asAdmin, run: (db) => db(CREATE_TAG, [SLUG]) },
		ArchiveTagAdmin: {
			as: asAdmin,
			run: (db) => db(SET_ARCHIVED, [SLUG, true]),
		},
		RestoreTagAdmin: {
			as: asAdmin,
			run: (db) => db(SET_ARCHIVED, [SLUG, false]),
		},
		AttachAdmin: {
			as: asAdmin,
			run: (db) => db(ATTACH, [NEW_LINK, MESSAGE, SLUG]),
		},
		DetachAdmin: { as: asAdmin, run: (db) => db(DETACH, [LIVE]) },
	},

	offSpec: {
		CreateTagB: {
			intent: 'Only an admin creates a message tag.',
			as: asB,
			scope: (st) => st.tag === 'none',
			run: (db) => db(CREATE_TAG, [SLUG]),
		},
		ArchiveTagB: {
			intent: 'Only an admin archives a message tag.',
			as: asB,
			run: (db) => db(SET_ARCHIVED, [SLUG, true]),
		},
		AttachB: {
			intent: 'Only an admin tags a message.',
			as: asB,
			run: (db) => db(ATTACH, [NEW_LINK, MESSAGE, SLUG]),
		},
		DetachB: {
			intent: 'Only an admin untags a message.',
			as: asB,
			run: (db) => db(DETACH, [LIVE]),
		},
		EraseLinkAdmin: {
			intent:
				'Nothing is hard-deleted (section 9; docs/database.md). The admin delete policy on message_tag_link remains.',
			as: asAdmin,
			run: (db) =>
				db(`delete from message_tag_link where tag_slug = $1`, [SLUG]),
		},
		EraseTagAdmin: {
			intent:
				'Nothing is hard-deleted (docs/database.md). Deleting a message_tag cascades to its links.',
			as: asAdmin,
			run: (db) => db(`delete from message_tag where slug = $1`, [SLUG]),
		},
		MoveLinkAdmin: {
			intent:
				'A link update changes only deleted (guard_message_tag_link_update, section 9).',
			as: asAdmin,
			run: (db) =>
				db(
					`update message_tag_link set message_id = (select id from message where id <> $2 order by id limit 1) where id = $1`,
					[LIVE, MESSAGE]
				),
		},
	},

	tables: [
		{
			table: 'message_tag',
			actor: admin,
			insert: {
				from: at({ tag: 'none' }),
				row: {
					slug: SLUG,
					label: 'State atlas',
					description: null,
					sort_order: 999,
				},
			},
			// The tag list's edit form and archive button.
			update: {
				from: at(),
				where: { slug: SLUG },
				declared: ['label', 'description', 'archived'],
			},
		},
		{
			table: 'message_tag_link',
			actor: admin,
			insert: {
				from: at(),
				row: { id: NEW_LINK, message_id: MESSAGE, tag_slug: SLUG },
			},
			update: {
				from: at({ live: 'yes' }),
				where: { id: LIVE },
				declared: ['deleted'],
			},
		},
	],

	probes: [
		{
			name: 'Link an archived tag',
			intent: 'An archived message_tag cannot be linked (section 9).',
			from: at({ tag: 'archived' }),
			consequence:
				'The message carries a live link to a tag that is archived. The admin page hides archived tags, so the link has no badge and no remove control.',
			async run(step) {
				const out = await step(
					admin,
					'links the archived tag to the message',
					ATTACH,
					[NEW_LINK, MESSAGE, SLUG]
				)
				return !(out.ok && out.rows > 0)
			},
		},
		{
			name: 'Restore a removed link while another is live',
			intent:
				'A restore cannot duplicate a live message_tag_link (checked Ideal item, section 9).',
			from: at({ live: 'yes', gone: 'yes' }),
			async run(step) {
				const out = await step(
					admin,
					'sets deleted back to false on the removed link',
					`update message_tag_link set deleted = false where id = $1`,
					[GONE]
				)
				return !(out.ok && out.rows > 0)
			},
		},
	],
} satisfies Adapter
