import type { Adapter, Actor, ActorDb, AdminDb, State } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const UID = {
	A: 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8',
	B: '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8',
	C: '7ad846a9-d55b-4035-8be2-dbcc70074f74',
}
type Who = 'A' | 'B'
const other = (x: Who): Who => (x === 'A' ? 'B' : 'A')
const [LESS, MORE] = [UID.A, UID.B].toSorted()
const PAIR = [LESS, MORE]

const actor = (who: Who, st: State): Actor => ({
	name: who,
	sub: UID[who],
	anonymous: st[`kind${who}`] === 'guest',
})
const A: Actor = { name: 'A', sub: UID.A }
const B: Actor = { name: 'B', sub: UID.B }
const members = (prev = 'none', last = 'none'): State => ({
	prev,
	last,
	kindA: 'member',
	kindB: 'member',
})

const INSERT = `insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type) values ($1, $2, $3, $4, $5)`
const DATED = `insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type, created_at) values ($1, $2, $3, $4, $5, now() + interval '100 years')`
const CHAT = `insert into chat_message (sender_uid, recipient_uid, message_type, lang) values ($1, $2, 'request', 'zul')`

// A row is named by its action and who sent it: "inviteA", "acceptB".
const rowName = (r: { action_type: string; uid_by: string }) =>
	`${r.action_type}${r.uid_by === UID.A ? 'A' : 'B'}`

async function seed(db: AdminDb, rows: string[]) {
	await db.withoutTriggers(async () => {
		await db.query(
			'delete from friend_request_action where uid_less = $1 and uid_more = $2',
			PAIR
		)
		for (const [i, name] of rows.entries()) {
			const by = name.slice(-1) as Who
			await db.query(
				`insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type, created_at)
				 values ($1, $2, $3, $4, $5, now() - make_interval(hours => $6))`,
				[
					UID[by],
					UID[other(by)],
					LESS,
					MORE,
					name.slice(0, -1),
					rows.length - i,
				]
			)
		}
	})
}

const act = (type: string, who: Who) => ({
	as: (st: State) => actor(who, st),
	run: (db: ActorDb) =>
		db(INSERT, [UID[who], UID[other(who)], LESS, MORE, type]),
})

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	stage: (db, st) =>
		seed(
			db,
			[st.prev, st.last].filter((r) => r !== 'none')
		),

	async read(db, before) {
		const r = await db.query(
			`select action_type, uid_by from friend_request_action where uid_less = $1 and uid_more = $2 order by created_at desc limit 2`,
			PAIR
		)
		return {
			...before,
			last: r.rows[0] ? rowName(r.rows[0]) : 'none',
			prev: r.rows[1] ? rowName(r.rows[1]) : 'none',
		}
	},

	actions: Object.fromEntries(
		['Invite', 'Accept', 'Decline', 'Cancel', 'Remove'].flatMap((type) =>
			(['A', 'B'] as Who[]).map((who) => [
				`${type}${who}`,
				act(type.toLowerCase(), who),
			])
		)
	),

	tables: [
		{
			table: 'friend_request_action',
			actor: A,
			insert: {
				from: members(),
				row: {
					uid_by: UID.A,
					uid_for: UID.B,
					uid_less: LESS,
					uid_more: MORE,
					action_type: 'invite',
				},
			},
			update: {
				from: members('none', 'inviteA'),
				where: { uid_by: UID.A, uid_less: LESS, uid_more: MORE },
				declared: [],
			},
		},
	],

	probes: [
		{
			name: "Forge the other person's accept",
			intent: 'Nobody can act as someone else.',
			from: members('none', 'inviteA'),
			run: async (step) =>
				!(
					await step(A, 'inserts an accept with uid_by = B', INSERT, [
						UID.B,
						UID.A,
						LESS,
						MORE,
						'accept',
					])
				).ok,
		},
		{
			name: 'Invite yourself',
			intent: 'A friendship needs two different people.',
			from: members(),
			consequence:
				'A pending request from A to A now sits in the log. Nobody can accept it.',
			run: async (step) =>
				!(
					await step(A, 'inserts an invite with uid_by = uid_for = A', INSERT, [
						UID.A,
						UID.A,
						UID.A,
						UID.A,
						'invite',
					])
				).ok,
		},
		{
			name: 'Act for a pair you are not in',
			intent: 'Only the two people in a pair can write its log.',
			from: members(),
			run: async (step) => {
				const [l, m] = [UID.B, UID.C].toSorted()
				return !(
					await step(A, 'inserts an invite from B to C', INSERT, [
						UID.B,
						UID.C,
						l,
						m,
						'invite',
					])
				).ok
			},
		},
		{
			name: 'Leave the pair keys empty',
			intent: 'Every action belongs to a pair.',
			from: members(),
			run: async (step) =>
				!(
					await step(
						A,
						'inserts an invite with uid_less and uid_more null',
						INSERT,
						[UID.A, UID.B, null, null, 'invite']
					)
				).ok,
		},
		{
			name: 'Swap the pair keys',
			intent: 'The pair key is always (lesser, greater).',
			from: members(),
			consequence:
				'The same two people now have two separate logs, and the trigger validates each on its own.',
			run: async (step) => {
				const o = await step(
					A,
					'inserts an invite with uid_less and uid_more swapped',
					INSERT,
					[UID.A, UID.B, MORE, LESS, 'invite']
				)
				// if the pair really had one log, this second invite would be "already sent"
				await step(
					A,
					'invites B again with the keys the right way round',
					INSERT,
					[UID.A, UID.B, LESS, MORE, 'invite']
				)
				return !o.ok
			},
		},
		{
			name: 'Send no action type',
			intent: 'Every row is one of the five actions.',
			from: members(),
			run: async (step) =>
				!(
					await step(A, 'inserts a row with action_type null', INSERT, [
						UID.A,
						UID.B,
						LESS,
						MORE,
						null,
					])
				).ok,
		},
		{
			name: 'Post-date an accept, then get removed',
			intent: 'Either friend can end a friendship.',
			from: members('none', 'inviteA'),
			consequence:
				'The view orders by created_at, so the post-dated accept stays the newest row for a century. They remain friends, and B can still message A.',
			run: async (step, db) => {
				await step(B, 'accepts, sending created_at 100 years ahead', DATED, [
					UID.B,
					UID.A,
					LESS,
					MORE,
					'accept',
				])
				await step(A, 'removes B as a friend', INSERT, [
					UID.A,
					UID.B,
					LESS,
					MORE,
					'remove',
				])
				await step(B, 'sends A a chat message', CHAT, [UID.B, UID.A])
				return !(
					await db.query('select are_friends($1, $2) as f', [UID.A, UID.B])
				).rows[0].f
			},
		},
		{
			name: 'Post-date an invite, then get declined',
			intent: 'The person invited can decline.',
			from: members(),
			consequence:
				'The decline is stored, and the request still shows as pending.',
			run: async (step, db) => {
				await step(A, 'invites B, sending created_at 100 years ahead', DATED, [
					UID.A,
					UID.B,
					LESS,
					MORE,
					'invite',
				])
				await step(B, 'declines', INSERT, [UID.B, UID.A, LESS, MORE, 'decline'])
				const status = (
					await db.query(
						`select status from friend_summary where uid_less = $1 and uid_more = $2`,
						PAIR
					)
				).rows[0]?.status
				return status !== 'pending'
			},
		},
		{
			name: 'Chat without being friends',
			intent: 'Only friends can message each other.',
			from: members(),
			run: async (step, db) => {
				let leaks = 0
				for (const history of [
					[],
					['inviteA'],
					['acceptB', 'removeA'],
					['inviteA', 'declineB'],
				]) {
					await seed(db, history)
					for (const who of [A, B]) {
						const o = await step(
							who,
							`messages the other after ${history.join(', ') || 'no history'}`,
							CHAT,
							[who.sub, who === A ? UID.B : UID.A]
						)
						if (o.ok) leaks++
					}
				}
				await seed(db, [])
				return leaks === 0
			},
		},
	],

	async races(connect, { become, attempt, say }) {
		const admin = await connect()
		const a = await connect()
		const b = await connect()
		const clean = () =>
			admin.query(
				'delete from friend_request_action where uid_less = $1 and uid_more = $2',
				PAIR
			)
		const send = (c: typeof a, who: Who, type: string) =>
			attempt(c, INSERT, [UID[who], UID[other(who)], LESS, MORE, type])
		const race = async (first: 'cancel' | 'accept') => {
			await clean()
			await admin.query(INSERT, [UID.A, UID.B, LESS, MORE, 'invite'])
			const [early, late] = first === 'cancel' ? [a, b] : [b, a]
			const who = (x: typeof a): Who => (x === a ? 'A' : 'B')
			const type = (x: typeof a) => (x === a ? 'cancel' : 'accept')
			// the early transaction validates and inserts, but has not committed yet
			await early.query('begin')
			await become(early, who(early) === 'A' ? A : B)
			const o1 = await send(early, who(early), type(early))
			await new Promise((r) => setTimeout(r, 20))
			await late.query('begin')
			await become(late, who(late) === 'A' ? A : B)
			// If the pair is locked, the late statement cannot finish until the early one commits.
			let settled = false
			const pending = send(late, who(late), type(late)).finally(
				() => (settled = true)
			)
			await new Promise((r) => setTimeout(r, 300))
			const waited = !settled
			if (waited) await early.query('commit')
			const o2 = await pending
			await late.query('commit')
			if (!waited) await early.query('commit')
			const rows = (
				await admin.query(
					`select action_type, uid_by from friend_request_action where uid_less = $1 and uid_more = $2 order by created_at desc limit 2`,
					PAIR
				)
			).rows
			const friends = (
				await admin.query('select are_friends($1, $2) as f', [UID.A, UID.B])
			).rows[0].f as boolean
			return {
				title:
					first === 'cancel'
						? 'A cancels while B accepts'
						: 'B accepts while A cancels',
				order: waited
					? `${who(early)} starts to ${type(early)}; ${who(late)}'s ${type(late)} waits for it; ${who(early)} commits; then ${who(late)}'s ${type(late)} is checked`
					: `${who(early)} starts to ${type(early)}; ${who(late)} ${type(late)}s and commits; ${who(early)} commits`,
				outcomes: { [type(early)]: say(o1), [type(late)]: say(o2) },
				after: members(
					rows[1] ? rowName(rows[1]) : 'none',
					rows[0] ? rowName(rows[0]) : 'none'
				),
				// As if one had run after the other: exactly one of the two can be valid.
				held: o1.ok !== o2.ok,
				consequence: waited
					? 'The second action waited for the first to commit and was then checked against the new state.'
					: friends
						? 'Both pass validation, because the trigger checks the status without locking the pair. They end up friends, and are_friends() is true, though A withdrew the request.'
						: 'Both pass validation, because the trigger checks the status without locking the pair. The log now holds a cancel after an accept; the pair ends up unconnected.',
			}
		}
		try {
			return [await race('cancel'), await race('accept')]
		} finally {
			await clean()
		}
	},
} satisfies Adapter
