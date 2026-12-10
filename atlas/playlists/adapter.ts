import type { Adapter, Actor, State, TableProbe } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const PL = 'a71a5000-0000-4000-8000-000000000101'
const LINK = 'a71a5000-0000-4000-8000-000000000102'
const PHRASE = 'a417afc8-6c80-4589-a314-55ac756b28f1'
const LANG = 'kok'
// create_playlist_with_links takes no id, so read() finds A's playlist by this title.
const TITLE = 'State atlas playlist'

const asA = (): Actor => ({ name: 'A', sub: A })
const asB = (st: State): Actor => ({
	name: 'B',
	sub: B,
	anonymous: st.kindB === 'guest',
})
const memberA = asA()
const memberB: Actor = { name: 'B', sub: B }

const live = (over: State = {}): State => ({
	pl: 'live',
	link: 'none',
	upA: 'on',
	upB: 'none',
	count: 'right',
	kindB: 'member',
	...over,
})

const CREATE = `select create_playlist_with_links($1, $2, null, null, null, $3::jsonb)`
const LINK_INSERT = `insert into playlist_phrase_link (id, playlist_id, phrase_id, "order", href) values ($1, $2, $3, 1, null)`
const UPSERT_VOTE = `insert into phrase_playlist_upvote (playlist_id, uid, deleted) values ($1, $2, false)
	on conflict (playlist_id, uid) do update set playlist_id = excluded.playlist_id, uid = excluded.uid, deleted = excluded.deleted`
const UNVOTE = `update phrase_playlist_upvote set deleted = true where playlist_id in ($1)`

const flag = (deleted: boolean | undefined, yes: string, no: string) =>
	deleted === undefined ? 'none' : deleted ? yes : no

/** Two tabs send the same upvote statement at once. `vote` and `unvote` are what the client sends. */
export const upvoteRaces =
	(vote: string, unvote: string): NonNullable<Adapter['races']> =>
	async (connect, { become, attempt, say }) => {
		const admin = await connect()
		const early = await connect()
		const late = await connect()
		const clean = () =>
			admin.query(`delete from phrase_playlist where id = $1`, [PL])
		// The early tab's statement runs and waits uncommitted; the late tab sends the same one.
		const overlap = async (
			title: string,
			startOn: boolean | null,
			sql: string,
			params: Array<unknown>
		) => {
			await clean()
			await admin.query(
				`insert into phrase_playlist (id, uid, title, lang) values ($1, $2, $3, $4)`,
				[PL, A, TITLE, LANG]
			)
			if (startOn !== null)
				await admin.query(
					`insert into phrase_playlist_upvote (playlist_id, uid, deleted) values ($1, $2, $3)`,
					[PL, B, !startOn]
				)
			await early.query('begin')
			await become(early, memberB)
			const o1 = await attempt(early, sql, params)
			await late.query('begin')
			await become(late, memberB)
			let settled = false
			const pending = attempt(late, sql, params).finally(() => (settled = true))
			await new Promise((r) => setTimeout(r, 300))
			const waited = !settled
			if (waited) await early.query('commit')
			const o2 = await pending
			await late.query('commit')
			if (!waited) await early.query('commit')
			const row = (
				await admin.query(
					`select upvote_count, (select count(*)::int from phrase_playlist_upvote where playlist_id = $1 and not deleted) as real from phrase_playlist where id = $1`,
					[PL]
				)
			).rows[0]
			const voteRow = (
				await admin.query(
					`select deleted from phrase_playlist_upvote where playlist_id = $1 and uid = $2`,
					[PL, B]
				)
			).rows[0]
			const upB = !voteRow ? 'none' : voteRow.deleted ? 'off' : 'on'
			return {
				title,
				order: waited
					? "the early tab sends the statement; the late tab's waits for it; the early tab commits; the late tab commits"
					: 'the early tab sends the statement; the late tab sends it and commits; the early tab commits',
				outcomes: { 'early tab': say(o1), 'late tab': say(o2) },
				after: live({
					upA: 'none',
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
					[PL, B]
				),
				await overlap('Two tabs un-upvote at once', true, unvote, [PL]),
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
		table: 'phrase_playlist',
		actor: memberA,
		insert: {
			from: live({ pl: 'none', upA: 'none' }),
			row: { ...sent, id: PL, title: TITLE, lang: LANG },
		},
		update: {
			from: live(),
			where: { id: PL },
			declared: ['title', 'description', 'href', 'cover_image_path', 'deleted'],
		},
	},
	{
		table: 'playlist_phrase_link',
		actor: memberA,
		insert: {
			from: live(),
			row: {
				...sent,
				id: LINK,
				playlist_id: PL,
				phrase_id: PHRASE,
				order: 1,
				href: null,
			},
		},
		update: {
			from: live({ link: 'liveA' }),
			where: { id: LINK },
			declared: ['deleted', 'href', 'order'],
		},
	},
	{
		table: 'phrase_playlist_upvote',
		actor: memberB,
		insert: {
			from: live(),
			row: { ...sent, playlist_id: PL, uid: B, deleted: false },
		},
		update: {
			from: live({ upB: 'on' }),
			where: { playlist_id: PL, uid: B },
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
			if (st.pl !== 'none')
				await db.query(
					`insert into phrase_playlist (id, uid, title, lang, deleted, upvote_count) values ($1, $2, $3, $4, $5, $6)`,
					[
						PL,
						A,
						TITLE,
						LANG,
						st.pl === 'deleted',
						on + (st.count === 'wrong' ? 1 : 0),
					]
				)
			if (st.link !== 'none')
				await db.query(
					`insert into playlist_phrase_link (id, uid, playlist_id, phrase_id, "order", deleted) values ($1, $2, $3, $4, 1, $5)`,
					[
						LINK,
						st.link.endsWith('A') ? A : B,
						PL,
						PHRASE,
						st.link.startsWith('deleted'),
					]
				)
			for (const [uid, v] of [
				[A, st.upA],
				[B, st.upB],
			])
				if (v !== 'none')
					await db.query(
						`insert into phrase_playlist_upvote (playlist_id, uid, deleted) values ($1, $2, $3)`,
						[PL, uid, v === 'off']
					)
		})
	},

	async read(db, before) {
		const lists = (
			await db.query(
				`select id, deleted, upvote_count from phrase_playlist where uid = $1 and title = $2`,
				[A, TITLE]
			)
		).rows
		if (lists.length > 1)
			throw new Error(
				'the model follows one playlist by A, and there are now several'
			)
		const pl = lists[0]
		const votes = pl
			? (
					await db.query(
						`select uid, deleted from phrase_playlist_upvote where playlist_id = $1`,
						[pl.id]
					)
				).rows
			: []
		const links = pl
			? (
					await db.query(
						`select uid, deleted from playlist_phrase_link where playlist_id = $1`,
						[pl.id]
					)
				).rows
			: []
		if (links.length > 1)
			throw new Error(
				'the model follows one phrase link, and there are now several'
			)
		const vote = (uid: string) =>
			flag(votes.find((v) => v.uid === uid)?.deleted, 'off', 'on')
		const link = links[0]
		return {
			...before,
			pl: flag(pl?.deleted, 'deleted', 'live'),
			link: link
				? `${link.deleted ? 'deleted' : 'live'}${link.uid === A ? 'A' : 'B'}`
				: 'none',
			upA: vote(A),
			upB: vote(B),
			count:
				!pl || pl.upvote_count === votes.filter((v) => !v.deleted).length
					? 'right'
					: 'wrong',
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		CreateA: {
			as: asA,
			scope: (st) => st.pl === 'none',
			run: (db) => db(CREATE, [LANG, TITLE, '[]']),
		},
		CreateWithPhraseA: {
			as: asA,
			scope: (st) => st.pl === 'none',
			run: (db) =>
				db(CREATE, [
					LANG,
					TITLE,
					JSON.stringify([{ phrase_id: PHRASE, href: null, order: 0 }]),
				]),
		},
		DeleteA: {
			as: asA,
			run: (db) =>
				db(`update phrase_playlist set deleted = true where id = $1`, [PL]),
		},
		LinkA: {
			as: asA,
			scope: (st) => st.link === 'none',
			run: (db) => db(LINK_INSERT, [LINK, PL, PHRASE]),
		},
		UnlinkA: {
			as: asA,
			run: (db) =>
				db(`update playlist_phrase_link set deleted = true where id = $1`, [
					LINK,
				]),
		},
		UpvoteA: { as: asA, run: (db) => db(UPSERT_VOTE, [PL, A]) },
		UpvoteB: { as: asB, run: (db) => db(UPSERT_VOTE, [PL, B]) },
		UnvoteA: { as: asA, run: (db) => db(UNVOTE, [PL]) },
		UnvoteB: { as: asB, run: (db) => db(UNVOTE, [PL]) },
	},

	offSpec: {
		RestorePlaylistA: {
			intent: 'A removed playlist stays removed.',
			as: asA,
			run: (db) =>
				db(`update phrase_playlist set deleted = false where id = $1`, [PL]),
		},
		RestoreLinkA: {
			intent:
				'A removed phrase stays removed; adding it again makes a new link.',
			as: asA,
			run: (db) =>
				db(`update playlist_phrase_link set deleted = false where id = $1`, [
					LINK,
				]),
		},
		ErasePlaylistA: {
			intent: 'A playlist is only ever flagged as removed, never erased.',
			as: asA,
			run: (db) => db(`delete from phrase_playlist where id = $1`, [PL]),
		},
		EraseLinkA: {
			intent: 'A phrase link is only ever flagged as removed, never erased.',
			as: asA,
			run: (db) => db(`delete from playlist_phrase_link where id = $1`, [LINK]),
		},
		EraseUpvoteB: {
			intent: 'An upvote is only ever switched off, never erased.',
			as: asB,
			run: (db) =>
				db(`delete from phrase_playlist_upvote where playlist_id = $1`, [PL]),
		},
		DeletePlaylistB: {
			intent: 'Only its owner can remove a playlist.',
			as: asB,
			run: (db) =>
				db(`update phrase_playlist set deleted = true where id = $1`, [PL]),
		},
		LinkB: {
			intent:
				"Only a playlist's owner adds phrases to it; the app shows the controls to the owner only.",
			as: asB,
			scope: (st) => st.link === 'none',
			run: (db) => db(LINK_INSERT, [LINK, PL, PHRASE]),
		},
		UnlinkByB: {
			intent: "Only a playlist's owner removes phrases from it.",
			as: asB,
			run: (db) =>
				db(`update playlist_phrase_link set deleted = true where id = $1`, [
					LINK,
				]),
		},
		VoteAsA: {
			intent: "Nobody can vote in another person's name.",
			as: asB,
			run: (db) => db(UPSERT_VOTE, [PL, A]),
		},
		UnvoteForA: {
			intent: "Nobody can change another person's vote.",
			as: asB,
			run: (db) =>
				db(
					`update phrase_playlist_upvote set deleted = true where playlist_id = $1 and uid = $2`,
					[PL, A]
				),
		},
	},

	tables: tables(),

	probes: [
		{
			name: 'Add the same phrase twice',
			intent: 'A phrase appears in a playlist at most once.',
			from: live({ link: 'liveA' }),
			consequence:
				'The playlist now lists the phrase twice. The manage dialog checks its own copy of the list first, so the app sends this only from a second tab or a stale cache.',
			async run(step, db) {
				const o = await step(
					memberA,
					'adds the same phrase to their playlist a second time',
					`insert into playlist_phrase_link (playlist_id, phrase_id, "order") values ($1, $2, 2)`,
					[PL, PHRASE]
				)
				// read() follows one link
				await db.query(
					`delete from playlist_phrase_link where playlist_id = $1 and id <> $2`,
					[PL, LINK]
				)
				return !o.ok
			},
		},
		{
			name: "Move a phrase link onto someone else's playlist",
			intent: 'A phrase link stays on the playlist it was added to.',
			from: live({ link: 'liveA' }),
			consequence:
				"A's link now sits on another person's playlist, and that person cannot remove it, because the update policy follows the link's uid.",
			async run(step, db) {
				const other = (
					await db.query(
						`select id from phrase_playlist where uid <> all($1::uuid[]) and not deleted limit 1`,
						[[A, B]]
					)
				).rows[0].id
				const o = await step(
					memberA,
					'moves their link to a playlist that belongs to neither A nor B',
					`update playlist_phrase_link set playlist_id = $1 where id = $2`,
					[other, LINK]
				)
				return !(o.ok && o.rows > 0)
			},
		},
	],

	races: upvoteRaces(UPSERT_VOTE, UNVOTE),
} satisfies Adapter
