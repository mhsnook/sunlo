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
const INSERT = `insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type) values ($1, $2, $3, $4, $5)`
const DATED = `insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type, created_at) values ($1, $2, $3, $4, $5, now() + interval '100 years')`
const CHAT = `insert into chat_message (sender_uid, recipient_uid, message_type, lang) values ($1, $2, 'request', 'zul')`

// A row is named by its action and who sent it: "inviteA", "acceptB".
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

/** The shortest log that gives both answers. */
const logFor = (st: State) =>
	st.yesA === 'yes' && st.yesB === 'yes'
		? ['inviteA', 'acceptB']
		: st.yesA === 'yes'
			? ['inviteA']
			: st.yesB === 'yes'
				? ['inviteB']
				: []

/** The action a person's button sends for an answer, from the state they see. */
const actionFor = (who: Who, answer: 'yes' | 'no', st: State) => {
	const mine = st[`yes${who}`] === 'yes'
	const theirs = st[`yes${other(who)}`] === 'yes'
	if (answer === 'yes') return theirs ? 'accept' : 'invite'
	return mine && theirs ? 'remove' : theirs ? 'decline' : 'cancel'
}

async function readAnswers(db: Pick<AdminDb, 'query'>) {
	const row = (
		await db.query(
			`select status, most_recent_uid_by from friend_summary where uid_less = $1 and uid_more = $2`,
			PAIR
		)
	).rows[0] as { status: string; most_recent_uid_by: string } | undefined
	const asking = (who: Who) =>
		row?.status === 'friends' ||
		(row?.status === 'pending' && row.most_recent_uid_by === UID[who])
			? 'yes'
			: 'no'
	return { yesA: asking('A'), yesB: asking('B') }
}

/** Today's design. A model that adds dimensions passes their starting values as `extra`, and every state here carries them. */
export const friendsAdapter = (extra: State = {}) => {
	const members = (yesA = 'no', yesB = 'no'): State => ({
		...extra,
		yesA,
		yesB,
		kindA: 'member',
		kindB: 'member',
	})

	return {
		database: DATABASE,
		describe:
			'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

		stage: (db, st) => seed(db, logFor(st)),

		read: async (db, before) => ({ ...before, ...(await readAnswers(db)) }),

		actions: Object.fromEntries(
			(['A', 'B'] as Who[]).flatMap((who) =>
				(['yes', 'no'] as const).map((answer) => [
					`${answer === 'yes' ? 'Yes' : 'No'}${who}`,
					{
						as: (st: State) => actor(who, st),
						run: (db: ActorDb, st: State) =>
							db(INSERT, [
								UID[who],
								UID[other(who)],
								LESS,
								MORE,
								actionFor(who, answer, st),
							]),
					},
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
					from: members('yes', 'no'),
					where: { uid_by: UID.A, uid_less: LESS, uid_more: MORE },
					declared: [],
				},
			},
		],

		probes: [
			{
				name: "Forge the other person's accept",
				intent: 'Nobody can act as someone else.',
				from: members('yes', 'no'),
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
				consequence: 'A row from A to A now sits in the log.',
				run: async (step) =>
					!(
						await step(
							A,
							'inserts an invite with uid_by = uid_for = A',
							INSERT,
							[UID.A, UID.A, UID.A, UID.A, 'invite']
						)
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
					'The same two people now have two separate logs, and are_friends() reads both.',
				run: async (step) =>
					!(
						await step(
							A,
							'inserts an invite with uid_less and uid_more swapped',
							INSERT,
							[UID.A, UID.B, MORE, LESS, 'invite']
						)
					).ok,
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
				from: members('yes', 'no'),
				consequence:
					'The post-dated accept stays newer than the remove for a century. They remain friends, and B can still message A.',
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
					await step(
						A,
						'invites B, sending created_at 100 years ahead',
						DATED,
						[UID.A, UID.B, LESS, MORE, 'invite']
					)
					await step(B, 'declines', INSERT, [
						UID.B,
						UID.A,
						LESS,
						MORE,
						'decline',
					])
					const status = (
						await db.query(
							`select status from friend_summary where uid_less = $1 and uid_more = $2`,
							PAIR
						)
					).rows[0]?.status
					return status === 'unconnected'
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
			const race = async (first: 'cancel' | 'accept') => {
				await clean()
				await admin.query(INSERT, [UID.A, UID.B, LESS, MORE, 'invite'])
				const [early, late] = first === 'cancel' ? [a, b] : [b, a]
				const who = (x: typeof a): Who => (x === a ? 'A' : 'B')
				const type = (x: typeof a) => (x === a ? 'cancel' : 'accept')
				const send = (x: typeof a) =>
					attempt(x, INSERT, [
						UID[who(x)],
						UID[other(who(x))],
						LESS,
						MORE,
						type(x),
					])
				// The early transaction inserts but has not committed when the late one runs.
				await early.query('begin')
				await become(early, who(early) === 'A' ? A : B)
				const o1 = await send(early)
				await late.query('begin')
				await become(late, who(late) === 'A' ? A : B)
				const o2 = await send(late)
				await late.query('commit')
				await early.query('commit')
				const friends = (
					await admin.query('select are_friends($1, $2) as f', [UID.A, UID.B])
				).rows[0].f as boolean
				return {
					title:
						first === 'cancel'
							? 'A cancels while B accepts'
							: 'B accepts while A cancels',
					order: `${who(early)} starts to ${type(early)}; ${who(late)} ${type(late)}s and commits; ${who(early)} commits`,
					outcomes: { [type(early)]: say(o1), [type(late)]: say(o2) },
					after: { ...members(), ...(await readAnswers(admin)) },
					// A withdrew, so they must not end up friends, whichever order the stamps fall in.
					held: !friends,
					consequence: friends
						? 'They end up friends, and are_friends() is true, though A withdrew the request.'
						: 'Both actions are stored. A no longer asks; B asks if the accept was stamped after the cancel.',
				}
			}
			try {
				return [await race('cancel'), await race('accept')]
			} finally {
				await clean()
			}
		},
	} satisfies Adapter
}

export default friendsAdapter()
