import type { Actor, Adapter, Probe } from 'state-atlas'
import current, { tables, upvoteRaces } from '../playlists/adapter.ts'
import {
	RULES,
	archivePhrases,
	futureStamp,
	rewriteKeys,
} from '../cross-table-rules.ts'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const PL = 'a71a5000-0000-4000-8000-000000000101'
const LINK = 'a71a5000-0000-4000-8000-000000000102'
const PHRASE = 'a417afc8-6c80-4589-a314-55ac756b28f1'
const PHRASE2 = 'd9da12a0-18f3-4836-af4b-8ea9423848ca'
const memberA: Actor = { name: 'A', sub: A }
const memberB: Actor = { name: 'B', sub: B }

const live = (over: Record<string, string> = {}) => ({
	pl: 'live',
	link: 'none',
	upA: 'on',
	upB: 'none',
	count: 'right',
	kindB: 'member',
	...over,
})

const LINK_INSERT = `insert into playlist_phrase_link (playlist_id, phrase_id, "order") values ($1, $2, 2) returning id`
const AHEAD = `now() + interval '100 years'`
// A second playlist by A, made only inside a probe and removed again; read() follows the one titled 'State atlas playlist'.
const OTHER_TITLE = 'State atlas playlist, probe'

const dropOtherPlaylist = async (db: Parameters<Probe['run']>[1]) => {
	await db.query(
		`delete from playlist_phrase_link where playlist_id in (select id from phrase_playlist where uid = $1 and title = $2)`,
		[A, OTHER_TITLE]
	)
	await db.query(`delete from phrase_playlist where uid = $1 and title = $2`, [
		A,
		OTHER_TITLE,
	])
}

const VOTE = `insert into phrase_playlist_upvote (playlist_id, uid) values ($1, $2)`
const UNVOTE = `delete from phrase_playlist_upvote where playlist_id = $1`
const UNLINK = `delete from playlist_phrase_link where id = $1`

// Adding a phrase is open to others now; there is no removed link or upvote
// to restore, and deleting one is how it is removed.
const {
	LinkB,
	UnlinkByB: _unlinkByB,
	RestoreLinkA: _restore,
	EraseLinkA: _eraseLink,
	EraseUpvoteB: _eraseUpvote,
	UnvoteForA: _unvote,
	// The app offers no restore; whether the database also refuses one is not a rule here.
	RestorePlaylistA: _restoreParent,
	...offSpec
} = current.offSpec!
const [playlistTable] = tables({ deleted: false })
const [, linkTable, upvoteTable] = tables()
const asB = (st: Record<string, string>): Actor => ({
	name: 'B',
	sub: B,
	anonymous: st.kindB === 'guest',
})
const gone = (v: string) =>
	v === 'off' || v.startsWith('deleted') ? 'none' : v

const rules: Array<Probe> = [
	{
		name: "Change a playlist's language",
		intent: "A playlist's language is fixed when it is made.",
		from: live(),
		consequence:
			'The playlist moves to another language, and its phrases no longer match it.',
		async run(step, db) {
			const o = await step(
				memberA,
				'changes the language of their playlist',
				`update phrase_playlist set lang = 'mar' where id = $1`,
				[PL]
			)
			if (o.ok && o.rows > 0)
				await db.withoutTriggers(() =>
					db.query(`update phrase_playlist set lang = 'kok' where id = $1`, [
						PL,
					])
				)
			return !(o.ok && o.rows > 0)
		},
	},
	{
		name: 'Rewrite id or created_at',
		intent: RULES.keys,
		from: live({ link: 'liveA' }),
		consequence:
			'The owner of a row can rewrite when it was created, or give it a new id.',
		run: async (step, db) =>
			(await rewriteKeys(step, db, [
				{ table: 'phrase_playlist', actor: memberA, key: { id: PL } },
				{ table: 'playlist_phrase_link', actor: memberA, key: { id: LINK } },
				{
					table: 'phrase_playlist_upvote',
					actor: memberA,
					key: { playlist_id: PL, uid: A },
				},
			])) === 0,
	},
	{
		name: 'Stamp a new row in the future',
		intent: RULES.stamp,
		from: live(),
		consequence:
			'A row stamped in the future sorts first until that time comes.',
		async run(step, db) {
			let kept = 0
			for (const stamp of [
				() =>
					futureStamp(
						step,
						db,
						memberA,
						'phrase_playlist',
						`insert into phrase_playlist (uid, title, lang, created_at) values ($1, $2, 'kok', ${AHEAD}) returning id`,
						[A, OTHER_TITLE]
					),
				() =>
					futureStamp(
						step,
						db,
						memberB,
						'phrase_playlist_upvote',
						`insert into phrase_playlist_upvote (playlist_id, uid, created_at) values ($1, $2, ${AHEAD}) returning playlist_id, uid`,
						[PL, B]
					),
				() =>
					futureStamp(
						step,
						db,
						memberA,
						'playlist_phrase_link',
						`insert into playlist_phrase_link (playlist_id, phrase_id, "order", created_at) values ($1, $2, 1, ${AHEAD}) returning id`,
						[PL, PHRASE2]
					),
			])
				if (await stamp()) kept++
			await dropOtherPlaylist(db)
			return kept === 0
		},
	},
	{
		name: 'Put an archived phrase on a playlist',
		intent: RULES.archived,
		from: live(),
		consequence: 'A playlist shows a phrase that an admin archived.',
		async run(step, db) {
			await archivePhrases(db, [PHRASE, PHRASE2], true)
			let made = 0
			for (const actor of [memberA, memberB]) {
				const o = await step(
					actor,
					'adds an archived phrase to the playlist',
					LINK_INSERT,
					[PL, PHRASE2]
				)
				if (o.ok) {
					made++
					await db.query(`delete from playlist_phrase_link where id = $1`, [
						o.returned!.id,
					])
				}
			}
			const created = await step(
				memberA,
				'makes a new playlist with an archived phrase',
				`select create_playlist_with_links('kok', $1, null, null, null, $2::jsonb)`,
				[
					OTHER_TITLE,
					JSON.stringify([{ phrase_id: PHRASE2, href: null, order: 0 }]),
				]
			)
			if (created.ok) made++
			await dropOtherPlaylist(db)
			await archivePhrases(db, [PHRASE, PHRASE2], false)
			return made === 0
		},
	},
]

export default {
	...current,
	// A link or upvote the database has marked deleted reads as absent, as the app shows it.
	async read(db, before) {
		const st = await current.read(db, before)
		return {
			...st,
			link: gone(st.link),
			upA: gone(st.upA),
			upB: gone(st.upB),
		}
	},
	actions: {
		...current.actions,
		LinkB,
		UnlinkA: { as: () => memberA, run: (db) => db(UNLINK, [LINK]) },
		UnlinkB: { as: asB, run: (db) => db(UNLINK, [LINK]) },
		UpvoteA: { as: () => memberA, run: (db) => db(VOTE, [PL, A]) },
		UpvoteB: { as: asB, run: (db) => db(VOTE, [PL, B]) },
		UnvoteA: { as: () => memberA, run: (db) => db(UNVOTE, [PL]) },
		UnvoteB: { as: asB, run: (db) => db(UNVOTE, [PL]) },
	},
	offSpec: {
		...offSpec,
		// Today's unlink: mark the link deleted.
		FlagLinkA: {
			intent: 'Nobody marks a link removed: removing one deletes it.',
			as: () => memberA,
			run: (db) =>
				db(`update playlist_phrase_link set deleted = true where id = $1`, [
					LINK,
				]),
		},
		// Today's unvote: mark the upvote deleted.
		FlagUpvoteB: {
			intent: 'Nobody updates an upvote: taking one back deletes it.',
			as: () => memberB,
			run: (db) =>
				db(
					`update phrase_playlist_upvote set deleted = true where playlist_id = $1 and uid = $2`,
					[PL, B]
				),
		},
		UnvoteForA: {
			intent: "Nobody can change another person's vote.",
			as: () => memberB,
			run: (db) =>
				db(
					`delete from phrase_playlist_upvote where playlist_id = $1 and uid = $2`,
					[PL, A]
				),
		},
	},
	tables: [
		// An insert may create a playlist that is already removed, so `deleted` counts as a column the app sends.
		playlistTable,
		{
			...linkTable,
			// Removing a link deletes it; the app still moves and relabels a live one.
			deletes: true,
			update: { ...linkTable.update!, declared: ['href', 'order'] },
		},
		{
			...upvoteTable,
			insert: { ...upvoteTable.insert!, row: { playlist_id: PL, uid: B } },
			// Taking an upvote back deletes it, and the app never updates one.
			deletes: true,
			update: { ...upvoteTable.update!, declared: [] },
		},
	],
	races: upvoteRaces(VOTE, UNVOTE),
	probes: [...current.probes!, ...rules],
} satisfies Adapter
