import type { Actor, Adapter, Probe, State } from 'state-atlas'
import current from '../friends/adapter.ts'
import {
	RULES,
	archivePhrases,
	futureStamp,
	rewriteKeys,
} from '../cross-table-rules.ts'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const [LESS, MORE] = [A, B].toSorted()
const MSG = 'a71a5000-0000-4000-8000-000000000950'
const PHRASE = 'a417afc8-6c80-4589-a314-55ac756b28f1'
const PHRASE2 = 'd9da12a0-18f3-4836-af4b-8ea9423848ca'
const memberA: Actor = { name: 'A', sub: A }
const memberB: Actor = { name: 'B', sub: B }
const asB = (st: State): Actor => ({
	name: 'B',
	sub: B,
	anonymous: st.kindB === 'guest',
})

const state = (over: State = {}): State => ({
	yesA: 'yes',
	yesB: 'yes',
	kindA: 'member',
	kindB: 'member',
	msg: 'none',
	...over,
})

// What the chat page sends to share a phrase with a friend.
const SEND = `insert into chat_message (recipient_uid, message_type, phrase_id, lang) values ($1, 'recommendation', $2, 'kok') returning id`
const FRIEND_ACTION = `insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type) values ($1, $2, $3, $4, $5)`

const rules: Array<Probe> = [
	{
		name: 'Remove a friend, then read the old messages',
		intent: 'Removing a friend does not hide the messages already sent.',
		from: state({ msg: 'unread' }),
		consequence:
			'A message disappears from the chat once the two stop being friends.',
		async run(step) {
			await step(memberA, 'removes B as a friend', FRIEND_ACTION, [
				A,
				B,
				LESS,
				MORE,
				'remove',
			])
			let seen = 0
			for (const who of [memberA, memberB]) {
				const o = await step(
					who,
					'reads the message A sent before the friendship ended',
					`select id from chat_message where id = $1`,
					[MSG]
				)
				if (o.ok && o.rows === 1) seen++
			}
			return seen === 2
		},
	},
	{
		name: 'Rewrite id or created_at',
		intent: RULES.keys,
		from: state({ msg: 'unread' }),
		consequence:
			'The owner of a row can rewrite when it was created, or give it a new id.',
		async run(step, db) {
			const invite = (
				await db.query(
					`select id from friend_request_action where uid_less = $1 and uid_more = $2 and uid_by = $3`,
					[LESS, MORE, A]
				)
			).rows[0].id
			return (
				(await rewriteKeys(step, db, [
					{ table: 'chat_message', actor: memberA, key: { id: MSG } },
					{ table: 'chat_message', actor: memberB, key: { id: MSG } },
					{
						table: 'friend_request_action',
						actor: memberA,
						key: { id: invite },
					},
				])) === 0
			)
		},
	},
	{
		name: 'Stamp a new row in the future',
		intent: RULES.stamp,
		from: state(),
		consequence:
			'A row stamped in the future sorts first until that time comes, and a friend action stamped there outranks every later one.',
		async run(step, db) {
			let kept = 0
			for (const stamp of [
				() =>
					futureStamp(
						step,
						db,
						memberB,
						'friend_request_action',
						`insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type, created_at) values ($1, $2, $3, $4, 'accept', now() + interval '100 years') returning id`,
						[B, A, LESS, MORE]
					),
				() =>
					futureStamp(
						step,
						db,
						memberB,
						'chat_message',
						`insert into chat_message (recipient_uid, message_type, phrase_id, lang, created_at) values ($1, 'recommendation', $2, 'kok', now() + interval '100 years') returning id`,
						[A, PHRASE]
					),
			])
				if (await stamp()) kept++
			return kept === 0
		},
	},
	{
		name: 'Share an archived phrase',
		intent: RULES.archived,
		from: state(),
		consequence: 'A chat shows a phrase that an admin archived.',
		async run(step, db) {
			await archivePhrases(db, [PHRASE2], true)
			const o = await step(memberA, 'shares an archived phrase with B', SEND, [
				B,
				PHRASE2,
			])
			if (o.ok)
				await db.query(`delete from chat_message where id = $1`, [
					o.returned!.id,
				])
			await archivePhrases(db, [PHRASE2], false)
			return !o.ok
		},
	},
]

export default {
	...current,

	async stage(db, st) {
		await current.stage(db, st)
		if (st.msg !== 'none')
			await db.withoutTriggers(() =>
				db.query(
					`insert into chat_message (id, sender_uid, recipient_uid, message_type, phrase_id, lang, read_at) values ($1, $2, $3, 'recommendation', $4, 'kok', $5)`,
					[MSG, A, B, PHRASE, st.msg === 'read' ? new Date() : null]
				)
			)
	},

	async read(db, before) {
		const messages = (
			await db.query(
				`select read_at from chat_message where sender_uid = $1 and recipient_uid = $2`,
				[A, B]
			)
		).rows
		if (messages.length > 1)
			throw new Error(
				'the model follows one message from A to B, and there are now several'
			)
		return {
			...(await current.read(db, before)),
			msg: !messages[0] ? 'none' : messages[0].read_at ? 'read' : 'unread',
		}
	},

	actions: {
		...current.actions,
		SendA: {
			as: (st) => ({ name: 'A', sub: A, anonymous: st.kindA === 'guest' }),
			scope: (st) => st.msg === 'none',
			run: (db) => db(SEND, [B, PHRASE]),
		},
		// What markChatRead sends for one unread message.
		ReadB: {
			as: asB,
			run: (db) =>
				db(`update chat_message set read_at = now() where id = $1`, [MSG]),
		},
	},

	tables: [
		...current.tables!.map((t) => ({
			...t,
			insert: t.insert && {
				...t.insert,
				from: { msg: 'none', ...t.insert.from },
			},
			update: t.update && {
				...t.update,
				from: { msg: 'none', ...t.update.from },
			},
		})),
		{
			table: 'chat_message',
			actor: memberB,
			insert: {
				from: state(),
				row: {
					recipient_uid: A,
					message_type: 'recommendation',
					phrase_id: PHRASE,
					lang: 'kok',
				},
			},
			update: {
				from: state({ msg: 'unread' }),
				where: { id: MSG },
				declared: ['read_at'],
			},
		},
	],

	races: async (connect, tools) =>
		(await current.races!(connect, tools)).map((r) => ({
			...r,
			after: { msg: 'none', ...r.after },
		})),

	probes: [
		...current.probes!.map((p) => ({ ...p, from: { msg: 'none', ...p.from } })),
		...rules,
	],
} satisfies Adapter
