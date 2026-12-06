import type { Adapter, Actor, State } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const [LESS, MORE] = [A, B].toSorted()
const MSG = 'a71a5000-0000-4000-8000-000000000401'
const PHRASE_B = 'a71a5000-0000-4000-8000-000000000402'
const TR = 'a71a5000-0000-4000-8000-000000000403'
// A seeded phrase for A to recommend.
const SHARED = 'a417afc8-6c80-4589-a314-55ac756b28f1'
const LANG = 'kok'

const memberA: Actor = { name: 'A', sub: A }
const memberB: Actor = { name: 'B', sub: B }
const asA = () => memberA
const asB = () => memberB

const at = (over: State = {}): State => ({
	fr: 'friends',
	msg: 'unread',
	nt: 'unread',
	...over,
})

const receipt = (rows: Array<{ read_at: Date | null }>) =>
	rows[0] ? (rows[0].read_at ? 'read' : 'unread') : 'none'

const SEND = `insert into chat_message (id, sender_uid, recipient_uid, lang, message_type, phrase_id, request_id, playlist_id, related_message_id, read_at)
	values ($1, $2, $3, $4, 'recommendation', $5, null, null, null, null)`
const MARK_READ = `update chat_message set read_at = now() where id in ($1)`
const MARK_NOTICE_READ = `update notification set read_at = now() where id in (select id from notification where uid = $1 and actor_uid = $2)`

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	async stage(db, st) {
		await db.withoutTriggers(async () => {
			await db.query(
				`insert into phrase (id, lang, text, added_by) values ($1, $2, 'State atlas phrase by B', $3)`,
				[PHRASE_B, LANG, B]
			)
			if (st.fr === 'friends')
				for (const [by, type, hours] of [
					[A, 'invite', 2],
					[B, 'accept', 1],
				] as const)
					await db.query(
						`insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type, created_at)
						values ($1, $2, $3, $4, $5, now() - make_interval(hours => $6))`,
						[by, by === A ? B : A, LESS, MORE, type, hours]
					)
			if (st.msg !== 'none')
				await db.query(
					`insert into chat_message (id, sender_uid, recipient_uid, lang, message_type, phrase_id, read_at)
					values ($1, $2, $3, $4, 'recommendation', $5, $6)`,
					[MSG, A, B, LANG, SHARED, st.msg === 'read' ? new Date() : null]
				)
			if (st.nt !== 'none')
				await db.query(
					`insert into notification (uid, type, actor_uid, phrase_id, read_at) values ($1, 'phrase_translated', $2, $3, $4)`,
					[B, A, PHRASE_B, st.nt === 'read' ? new Date() : null]
				)
		})
	},

	async read(db, before) {
		const fr = (await db.query(`select are_friends($1, $2) as f`, [A, B]))
			.rows[0].f as boolean
		const messages = (
			await db.query(
				`select read_at from chat_message where id = $1 or (sender_uid = $2 and recipient_uid = $3)`,
				[MSG, A, B]
			)
		).rows
		if (messages.length > 1)
			throw new Error(
				'the model follows one message, and there are now several'
			)
		const notices = (
			await db.query(
				`select read_at from notification where uid = $1 and actor_uid = $2`,
				[B, A]
			)
		).rows
		if (notices.length > 1)
			throw new Error(
				'the model follows one notification, and there are now several'
			)
		return {
			...before,
			fr: fr ? 'friends' : 'apart',
			msg: receipt(messages),
			nt: receipt(notices),
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		UnfriendA: {
			as: asA,
			run: (db) =>
				db(
					`insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type) values ($1, $2, $3, $4, 'remove')`,
					[A, B, LESS, MORE]
				),
		},
		SendA: {
			as: asA,
			scope: (st) => st.msg === 'none',
			run: (db) => db(SEND, [MSG, A, B, LANG, SHARED]),
		},
		ReadB: { as: asB, run: (db) => db(MARK_READ, [MSG]) },
		TranslateA: {
			as: asA,
			scope: (st) => st.nt === 'none',
			run: (db) =>
				db(
					`insert into phrase_translation (id, phrase_id, lang, text, added_by) values ($1, $2, 'eng', 'State atlas translation', $3)`,
					[TR, PHRASE_B, A]
				),
		},
		ReadNoticeB: { as: asB, run: (db) => db(MARK_NOTICE_READ, [B, A]) },
	},

	offSpec: {
		UnreadMessageB: {
			intent: 'A recipient can only mark a message read (§10).',
			as: asB,
			run: (db) =>
				db(`update chat_message set read_at = null where id = $1`, [MSG]),
		},
		MarkSentReadA: {
			intent: 'Only the recipient marks a message read.',
			as: asA,
			run: (db) => db(MARK_READ, [MSG]),
		},
		SendAsA: {
			intent: "Nobody sends a message in another person's name.",
			as: asB,
			scope: (st) => st.msg === 'none',
			run: (db) => db(SEND, [MSG, A, B, LANG, SHARED]),
		},
		SendAsGuestA: {
			intent: 'Guests cannot add public content.',
			as: () => ({ name: 'A', sub: A, anonymous: true }),
			scope: (st) => st.msg === 'none',
			run: (db) => db(SEND, [MSG, A, B, LANG, SHARED]),
		},
		EraseMessageA: {
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md).',
			as: asA,
			run: (db) => db(`delete from chat_message where id = $1`, [MSG]),
		},
		EraseMessageB: {
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md).',
			as: asB,
			run: (db) => db(`delete from chat_message where id = $1`, [MSG]),
		},
		UnreadNoticeB: {
			intent: 'A notification update can only mark it read (§10).',
			as: asB,
			run: (db) =>
				db(
					`update notification set read_at = null where uid = $1 and actor_uid = $2`,
					[B, A]
				),
		},
		ReadNoticeForB: {
			intent: "Nobody marks another person's notification read.",
			as: asA,
			run: (db) => db(MARK_NOTICE_READ, [B, A]),
		},
		NotifyByHandA: {
			intent: 'Only security-definer triggers create notifications (§10).',
			as: asA,
			scope: (st) => st.nt === 'none',
			run: (db) =>
				db(
					`insert into notification (uid, type, actor_uid, phrase_id) values ($1, 'phrase_translated', $2, $3)`,
					[B, A, PHRASE_B]
				),
		},
		EraseNoticeB: {
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md).',
			as: asB,
			run: (db) =>
				db(`delete from notification where uid = $1 and actor_uid = $2`, [
					B,
					A,
				]),
		},
	},

	tables: [
		{
			table: 'chat_message',
			actor: memberA,
			insert: {
				from: at({ msg: 'none' }),
				// The app also sends read_at = null; it is left out so the probe tries a timestamp.
				row: {
					id: MSG,
					sender_uid: A,
					recipient_uid: B,
					lang: LANG,
					message_type: 'recommendation',
					phrase_id: SHARED,
					request_id: null,
					playlist_id: null,
					related_message_id: null,
				},
			},
		},
		{
			table: 'chat_message',
			actor: memberB,
			update: {
				from: at(),
				where: { id: MSG },
				declared: ['read_at'],
			},
		},
		{
			table: 'notification',
			actor: memberB,
			update: {
				from: at(),
				where: { uid: B, actor_uid: A },
				declared: ['read_at'],
			},
		},
	],

	probes: [
		{
			name: 'Rewrite the content of a received message',
			intent: 'A recipient can only mark a message read (§10).',
			from: at(),
			consequence:
				"B changed what A said. The thread shows the new content as A's message.",
			async run(step) {
				const o = await step(
					memberB,
					"replaces the content of A's message",
					`update chat_message set content = '{"text":"rewritten by B"}'::jsonb where id = $1`,
					[MSG]
				)
				return !(o.ok && o.rows > 0)
			},
		},
		{
			name: 'Backdate a read receipt',
			intent: 'A recipient can only mark a message read (§10).',
			from: at({ msg: 'read' }),
			consequence: 'The message now reads as seen a year before it was sent.',
			async run(step) {
				const o = await step(
					memberB,
					'sets read_at a year in the past',
					`update chat_message set read_at = now() - interval '1 year' where id = $1`,
					[MSG]
				)
				return !(o.ok && o.rows > 0)
			},
		},
	],
} satisfies Adapter
