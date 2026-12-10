import type { Adapter, Actor, State, TableProbe } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const REQ = 'a71a5000-0000-4000-8000-000000000001'
const COM = 'a71a5000-0000-4000-8000-000000000002'
const LINK = 'a71a5000-0000-4000-8000-000000000003'
const REPLY = 'a71a5000-0000-4000-8000-000000000004'
const PHRASE = 'a417afc8-6c80-4589-a314-55ac756b28f1'
const LANG = 'kok'

const asA = (): Actor => ({ name: 'A', sub: A })
const asB = (st: State): Actor => ({
	name: 'B',
	sub: B,
	anonymous: st.kindB === 'guest',
})
const memberA = asA()
const memberB: Actor = { name: 'B', sub: B }

const live = (over: State = {}): State => ({
	req: 'live',
	upA: 'on',
	upB: 'none',
	count: 'right',
	com: 'none',
	link: 'none',
	kindB: 'member',
	...over,
})

const UPSERT_VOTE = `insert into phrase_request_upvote (request_id, uid, deleted) values ($1, $2, false)
	on conflict (request_id, uid) do update set request_id = excluded.request_id, uid = excluded.uid, deleted = excluded.deleted`

const flag = (deleted: boolean | undefined, yes: string, no: string) =>
	deleted === undefined ? 'none' : deleted ? yes : no

/** Two tabs send the same upvote statement at once. `vote` and `unvote` are what the client sends. */
export const upvoteRaces =
	(vote: string, unvote: string): NonNullable<Adapter['races']> =>
	async (connect, { become, attempt, say }) => {
		const admin = await connect()
		const one = await connect()
		const two = await connect()
		const clean = () =>
			admin.query(`delete from phrase_request where id = $1`, [REQ])
		// Tab one's statement runs and waits uncommitted; tab two sends the same one; then both commit.
		const overlap = async (
			title: string,
			startOn: boolean | null,
			sql: string,
			params: unknown[]
		) => {
			await clean()
			await admin.query(
				`insert into phrase_request (id, requester_uid, lang, prompt) values ($1, $2, $3, 'How do I say this?')`,
				[REQ, A, LANG]
			)
			if (startOn !== null)
				await admin.query(
					`insert into phrase_request_upvote (request_id, uid, deleted) values ($1, $2, $3)`,
					[REQ, B, !startOn]
				)
			await one.query('begin')
			await become(one, memberB)
			const o1 = await attempt(one, sql, params)
			await two.query('begin')
			await become(two, memberB)
			const second = attempt(two, sql, params)
			await new Promise((r) => setTimeout(r, 50))
			await one.query('commit')
			const o2 = await second
			await two.query('commit')
			const row = (
				await admin.query(
					`select upvote_count, (select count(*)::int from phrase_request_upvote where request_id = $1 and not deleted) as real from phrase_request where id = $1`,
					[REQ]
				)
			).rows[0]
			const voteRow = (
				await admin.query(
					`select deleted from phrase_request_upvote where request_id = $1 and uid = $2`,
					[REQ, B]
				)
			).rows[0]
			const upB = !voteRow ? 'none' : voteRow.deleted ? 'off' : 'on'
			return {
				title,
				order:
					'tab one sends the statement and has not committed; tab two sends the same statement; tab one commits; tab two commits',
				outcomes: { 'tab one': say(o1), 'tab two': say(o2) },
				after: live({
					upB,
					count: row.upvote_count === row.real ? 'right' : 'wrong',
				}),
				held: row.upvote_count === row.real,
				consequence: `upvote_count is ${row.upvote_count} and ${row.real} upvote rows are on.`,
			}
		}
		try {
			return [
				await overlap(
					'Two tabs upvote for the first time at once',
					null,
					vote,
					[REQ, B]
				),
				await overlap('Two tabs un-upvote at once', true, unvote, [REQ]),
			]
		} finally {
			await clean()
		}
	}

/** The column probes. `sent` adds columns that every insert is meant to send. */
export const tables = (
	sent: Record<string, unknown> = {}
): Array<TableProbe> => [
	{
		table: 'phrase_request',
		actor: memberA,
		insert: {
			from: live({ req: 'none', upA: 'none' }),
			row: {
				...sent,
				id: REQ,
				prompt: 'How do I say this?',
				lang: LANG,
				requester_uid: A,
			},
		},
		update: {
			from: live(),
			where: { id: REQ },
			declared: ['prompt', 'deleted'],
		},
	},
	{
		table: 'phrase_request_upvote',
		actor: memberB,
		insert: {
			from: live(),
			row: { ...sent, request_id: REQ, uid: B, deleted: false },
		},
		update: {
			from: live({ upB: 'on' }),
			where: { request_id: REQ, uid: B },
			declared: ['deleted'],
		},
	},
	{
		table: 'request_comment',
		actor: memberB,
		insert: {
			from: live(),
			row: { ...sent, request_id: REQ, content: 'Like this.' },
		},
		update: {
			from: live({ com: 'live' }),
			where: { id: COM },
			declared: ['content', 'deleted'],
		},
	},
	{
		table: 'comment_phrase_link',
		actor: memberB,
		insert: {
			from: live({ com: 'live' }),
			row: { ...sent, comment_id: COM, request_id: REQ, phrase_id: PHRASE },
		},
		update: {
			from: live({ com: 'live', link: 'live' }),
			where: { id: LINK },
			declared: ['deleted'],
		},
	},
]

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	async stage(db, st) {
		const on = [st.upA, st.upB].filter((v) => v === 'on').length
		await db.withoutTriggers(async () => {
			if (st.req !== 'none')
				await db.query(
					`insert into phrase_request (id, requester_uid, lang, prompt, deleted, upvote_count) values ($1, $2, $3, 'How do I say this?', $4, $5)`,
					[
						REQ,
						A,
						LANG,
						st.req === 'deleted',
						on + (st.count === 'wrong' ? 1 : 0),
					]
				)
			for (const [uid, v] of [
				[A, st.upA],
				[B, st.upB],
			])
				if (v !== 'none')
					await db.query(
						`insert into phrase_request_upvote (request_id, uid, deleted) values ($1, $2, $3)`,
						[REQ, uid, v === 'off']
					)
			if (st.com !== 'none')
				await db.query(
					`insert into request_comment (id, request_id, uid, content, deleted) values ($1, $2, $3, $4, $5)`,
					[
						COM,
						REQ,
						B,
						st.com === 'deleted' ? '' : 'Like this.',
						st.com === 'deleted',
					]
				)
			if (st.link !== 'none')
				await db.query(
					`insert into comment_phrase_link (id, request_id, comment_id, phrase_id, uid, deleted) values ($1, $2, $3, $4, $5, $6)`,
					[LINK, REQ, COM, PHRASE, B, st.link === 'deleted']
				)
		})
	},

	async read(db, before) {
		const req = (
			await db.query(
				`select deleted, upvote_count from phrase_request where id = $1`,
				[REQ]
			)
		).rows[0]
		const votes = (
			await db.query(
				`select uid, deleted from phrase_request_upvote where request_id = $1`,
				[REQ]
			)
		).rows
		const comments = (
			await db.query(
				`select id, deleted from request_comment where request_id = $1 and uid = $2 and parent_comment_id is null`,
				[REQ, B]
			)
		).rows
		if (comments.length > 1)
			throw new Error(
				'the model follows one comment by B, and there are now several'
			)
		const links = comments.length
			? (
					await db.query(
						`select deleted from comment_phrase_link where comment_id = $1`,
						[comments[0].id]
					)
				).rows
			: []
		if (links.length > 1)
			throw new Error(
				'the model follows one phrase link, and there are now several'
			)
		const vote = (uid: string) =>
			flag(votes.find((v) => v.uid === uid)?.deleted, 'off', 'on')
		return {
			...before,
			req: flag(req?.deleted, 'deleted', 'live'),
			upA: vote(A),
			upB: vote(B),
			count:
				!req || req.upvote_count === votes.filter((v) => !v.deleted).length
					? 'right'
					: 'wrong',
			com: flag(comments[0]?.deleted, 'deleted', 'live'),
			link: flag(links[0]?.deleted, 'deleted', 'live'),
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		PostA: {
			as: asA,
			scope: (st) => st.req === 'none',
			run: (db) =>
				db(
					`insert into phrase_request (id, prompt, lang, requester_uid) values ($1, 'How do I say this?', $2, $3)`,
					[REQ, LANG, A]
				),
		},
		DeleteRequestA: {
			as: asA,
			run: (db) =>
				db(`update phrase_request set deleted = true where id = $1`, [REQ]),
		},
		UpvoteA: { as: asA, run: (db) => db(UPSERT_VOTE, [REQ, A]) },
		UpvoteB: { as: asB, run: (db) => db(UPSERT_VOTE, [REQ, B]) },
		UnvoteA: {
			as: asA,
			run: (db) =>
				db(
					`update phrase_request_upvote set deleted = true where request_id = $1`,
					[REQ]
				),
		},
		UnvoteB: {
			as: asB,
			run: (db) =>
				db(
					`update phrase_request_upvote set deleted = true where request_id = $1`,
					[REQ]
				),
		},
		CommentB: {
			as: asB,
			scope: (st) => st.com === 'none',
			run: (db) =>
				db(`select create_comment_with_phrases($1, 'Like this.', null, '{}')`, [
					REQ,
				]),
		},
		CommentPhraseB: {
			as: asB,
			scope: (st) => st.com === 'none',
			run: (db) =>
				db(
					`select create_comment_with_phrases($1, 'Like this.', null, array[$2]::uuid[])`,
					[REQ, PHRASE]
				),
		},
		AttachB: {
			as: asB,
			scope: (st) => st.link === 'none',
			run: (db) =>
				db(
					`insert into comment_phrase_link (comment_id, request_id, phrase_id) values ($1, $2, $3)`,
					[COM, REQ, PHRASE]
				),
		},
		DetachB: {
			as: asB,
			run: (db) =>
				db(
					`update comment_phrase_link set deleted = true where comment_id = $1 and phrase_id = $2`,
					[COM, PHRASE]
				),
		},
		DeleteCommentB: {
			as: asB,
			run: (db) =>
				db(`update request_comment set deleted = true where id = $1`, [COM]),
		},
	},

	offSpec: {
		RestoreRequestA: {
			intent: 'A removed request stays removed.',
			as: asA,
			run: (db) =>
				db(`update phrase_request set deleted = false where id = $1`, [REQ]),
		},
		RestoreCommentB: {
			intent: 'A removed comment stays removed.',
			as: asB,
			run: (db) =>
				db(`update request_comment set deleted = false where id = $1`, [COM]),
		},
		RestoreLinkB: {
			intent:
				'A detached phrase stays detached; attaching it again makes a new link.',
			as: asB,
			run: (db) =>
				db(`update comment_phrase_link set deleted = false where id = $1`, [
					LINK,
				]),
		},
		EraseRequestA: {
			intent: 'A request is only ever flagged as removed, never erased.',
			as: asA,
			run: (db) => db(`delete from phrase_request where id = $1`, [REQ]),
		},
		EraseCommentB: {
			intent: 'A comment is only ever flagged as removed, never erased.',
			as: asB,
			run: (db) => db(`delete from request_comment where id = $1`, [COM]),
		},
		EraseLinkB: {
			intent: 'A phrase link is only ever flagged as removed, never erased.',
			as: asB,
			run: (db) => db(`delete from comment_phrase_link where id = $1`, [LINK]),
		},
		EraseUpvoteB: {
			intent: 'An upvote is only ever switched off, never erased.',
			as: asB,
			run: (db) =>
				db(`delete from phrase_request_upvote where request_id = $1`, [REQ]),
		},
		DeleteRequestB: {
			intent: 'Only its owner can remove a request.',
			as: asB,
			run: (db) =>
				db(`update phrase_request set deleted = true where id = $1`, [REQ]),
		},
		DeleteCommentA: {
			intent: 'Only its author can remove a comment.',
			as: asA,
			run: (db) =>
				db(`update request_comment set deleted = true where id = $1`, [COM]),
		},
		UnvoteForA: {
			intent: "Nobody can change another person's vote.",
			as: asB,
			run: (db) =>
				db(
					`update phrase_request_upvote set deleted = true where request_id = $1 and uid = $2`,
					[REQ, A]
				),
		},
		VoteAsA: {
			intent: "Nobody can vote in another person's name.",
			as: asB,
			run: (db) => db(UPSERT_VOTE, [REQ, A]),
		},
		DetachByA: {
			intent: "Only a comment's author can change its phrases.",
			as: asA,
			run: (db) =>
				db(`update comment_phrase_link set deleted = true where id = $1`, [
					LINK,
				]),
		},
	},

	tables: tables(),

	probes: [
		{
			name: 'Write on a removed comment',
			intent: 'Removing a comment blanks its text for good.',
			from: live({ com: 'deleted' }),
			consequence:
				'The comment is still flagged as removed, and now has text again.',
			async run(step, db) {
				await step(
					memberB,
					'updates the content of their removed comment',
					`update request_comment set content = 'Still here.' where id = $1`,
					[COM]
				)
				return (
					(
						await db.query(
							`select content from request_comment where id = $1`,
							[COM]
						)
					).rows[0].content === ''
				)
			},
		},
		{
			name: "Erase a comment that has other people's replies",
			intent: "Nobody can destroy another person's comment.",
			from: live({ com: 'live' }),
			consequence:
				"A's reply is erased along with B's comment, through the foreign key's cascade. Flagging the comment as removed, which is what the app does, would have kept the reply.",
			async run(step, db) {
				await db.query(
					`insert into request_comment (id, request_id, parent_comment_id, uid, content) values ($1, $2, $3, $4, 'Thanks!')`,
					[REPLY, REQ, COM, A]
				)
				await step(
					memberB,
					'deletes their comment outright, which has a reply from A',
					`delete from request_comment where id = $1`,
					[COM]
				)
				return (
					(
						await db.query(`select 1 from request_comment where id = $1`, [
							REPLY,
						])
					).rowCount === 1
				)
			},
		},
		{
			name: 'Attach a phrase to a comment under the wrong request',
			intent: "A phrase link's request is its comment's request.",
			from: live({ com: 'live' }),
			consequence:
				'The link row names one request, and its comment belongs to another.',
			async run(step, db) {
				const other = (
					await db.query(
						`select id from phrase_request where id <> $1 limit 1`,
						[REQ]
					)
				).rows[0].id
				const o = await step(
					memberB,
					'links a phrase to their comment, naming a different request',
					`insert into comment_phrase_link (comment_id, request_id, phrase_id) values ($1, $2, $3)`,
					[COM, other, PHRASE]
				)
				return !o.ok
			},
		},
		{
			name: "Attach a phrase to someone else's comment",
			intent: "Only a comment's author can change its phrases.",
			from: live({ com: 'live' }),
			async run(step) {
				const o = await step(
					memberA,
					"links a phrase to B's comment",
					`insert into comment_phrase_link (comment_id, request_id, phrase_id) values ($1, $2, $3)`,
					[COM, REQ, PHRASE]
				)
				return !o.ok
			},
		},
		{
			name: 'Attach more than four phrases',
			intent: 'A comment carries at most four phrases.',
			from: live({ com: 'live' }),
			consequence:
				'The limit lives in create_comment_with_phrases, and a direct insert does not pass through it.',
			async run(step, db) {
				const phrases = (await db.query(`select id from phrase limit 5`)).rows
				let accepted = 0
				for (const p of phrases) {
					const o = await step(
						memberB,
						'links one more phrase to their comment',
						`insert into comment_phrase_link (comment_id, request_id, phrase_id) values ($1, $2, $3)`,
						[COM, REQ, p.id]
					)
					if (o.ok) accepted++
				}
				// read() follows one link
				await db.query(
					`delete from comment_phrase_link where comment_id = $1`,
					[COM]
				)
				return accepted <= 4
			},
		},
	],

	races: upvoteRaces(
		UPSERT_VOTE,
		`update phrase_request_upvote set deleted = true where request_id = $1`
	),
} satisfies Adapter
