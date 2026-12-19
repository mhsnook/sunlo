import type {
	Actor,
	ActorDb,
	Adapter,
	AdminDb,
	Probe,
	RaceResult,
	State,
} from 'state-atlas'
import { RULES, futureStamp, rewriteKeys } from '../cross-table-rules.ts'
import { upvoteRaces as playlistRaces } from '../playlists/adapter.ts'
import { upvoteRaces as requestRaces } from '../requests/adapter.ts'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const ADMIN = 'a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0'
// The row a link hangs on, the link itself, a request above a comment, A's
// tag, and the message an admin tags.
const PARENT = 'a71a5000-0000-4000-8000-000000000970'
const LINK = 'a71a5000-0000-4000-8000-000000000971'
const REQUEST = 'a71a5000-0000-4000-8000-000000000972'
const TAG = 'a71a5000-0000-4000-8000-000000000973'
const MESSAGE = 'a71a5000-0000-4000-8000-000000000974'
const SLUG = 'state-atlas'
// The comment and playlist B's upvotes hang on, apart from the ones above so
// that a probe can stage every table at once.
const VOTED_COMMENT = 'a71a5000-0000-4000-8000-000000000975'
const VOTED_PLAYLIST = 'a71a5000-0000-4000-8000-000000000976'
// A seeded phrase, for the phrase on a comment or a playlist.
const PHRASE = 'd9da12a0-18f3-4836-af4b-8ea9423848ca'
const LANG = 'kok'

const memberA: Actor = { name: 'A', sub: A }
const memberB: Actor = { name: 'B', sub: B }
const admin: Actor = { name: 'admin', sub: ADMIN }
const guest: Actor = { name: 'guest', sub: B, anonymous: true }

const stageRequest = (db: AdminDb, id: string, removed: boolean) =>
	db.query(
		`insert into phrase_request (id, requester_uid, lang, prompt, deleted) values ($1, $2, $3, 'State atlas request', $4) on conflict do nothing`,
		[id, B, LANG, removed]
	)
const stageComment = (db: AdminDb, id: string, uid: string, removed: boolean) =>
	db.query(
		`insert into request_comment (id, request_id, uid, content, deleted) values ($1, $2, $3, 'State atlas comment', $4)`,
		[id, REQUEST, uid, removed]
	)
const stagePlaylist = (db: AdminDb, id: string, removed: boolean) =>
	db.query(
		`insert into phrase_playlist (id, uid, title, lang, deleted) values ($1, $2, 'State atlas playlist of B', $3, $4)`,
		[id, B, LANG, removed]
	)

type Kind = {
	table: string
	// The link's key: the pair of rows it joins.
	key: Record<string, string>
	// Who adds the link.
	adder: Actor
	// The other columns A's client sends to add it.
	extra?: Record<string, unknown>
	// The row the link hangs on: its table, key and flag.
	parent: {
		table: string
		column: string
		id: string
		flag: 'deleted' | 'archived'
	}
	stageParent: (db: AdminDb, removed: boolean) => Promise<unknown>
	// The stored count the link adds to, for upvotes.
	count?: string
}

const KINDS: Record<string, Kind> = {
	commentPhrase: {
		table: 'comment_phrase_link',
		key: { comment_id: PARENT, phrase_id: PHRASE },
		extra: { request_id: REQUEST },
		adder: memberA,
		parent: {
			table: 'request_comment',
			column: 'id',
			id: PARENT,
			flag: 'deleted',
		},
		async stageParent(db, removed) {
			await stageRequest(db, REQUEST, false)
			await stageComment(db, PARENT, A, removed)
		},
	},
	playlistPhrase: {
		table: 'playlist_phrase_link',
		key: { playlist_id: PARENT, phrase_id: PHRASE },
		extra: { order: 1 },
		adder: memberA,
		parent: {
			table: 'phrase_playlist',
			column: 'id',
			id: PARENT,
			flag: 'deleted',
		},
		stageParent: (db, removed) => stagePlaylist(db, PARENT, removed),
	},
	phraseTag: {
		table: 'phrase_tag',
		key: { phrase_id: PARENT, tag_id: TAG },
		adder: memberA,
		parent: { table: 'phrase', column: 'id', id: PARENT, flag: 'archived' },
		async stageParent(db, removed) {
			await db.query(
				`insert into phrase (id, lang, text, added_by, archived) values ($1, $2, 'State atlas phrase 970', $3, $4)`,
				[PARENT, LANG, B, removed]
			)
			await db.query(
				`insert into tag (id, name, lang, added_by) values ($1, 'state atlas', $2, $3)`,
				[TAG, LANG, A]
			)
		},
	},
	messageTag: {
		table: 'message_tag_link',
		key: { message_id: MESSAGE, tag_slug: SLUG },
		adder: admin,
		parent: {
			table: 'message_tag',
			column: 'slug',
			id: SLUG,
			flag: 'archived',
		},
		async stageParent(db, removed) {
			await db.query(
				`insert into message_tag (slug, label, archived) values ($1, 'State atlas', $2)`,
				[SLUG, removed]
			)
			await db.query(`insert into message (id) values ($1)`, [MESSAGE])
		},
	},
	requestVote: {
		table: 'phrase_request_upvote',
		key: { request_id: PARENT, uid: A },
		adder: memberA,
		parent: {
			table: 'phrase_request',
			column: 'id',
			id: PARENT,
			flag: 'deleted',
		},
		stageParent: (db, removed) => stageRequest(db, PARENT, removed),
		count: 'phrase_request',
	},
	playlistVote: {
		table: 'phrase_playlist_upvote',
		key: { playlist_id: VOTED_PLAYLIST, uid: A },
		adder: memberA,
		parent: {
			table: 'phrase_playlist',
			column: 'id',
			id: VOTED_PLAYLIST,
			flag: 'deleted',
		},
		stageParent: (db, removed) => stagePlaylist(db, VOTED_PLAYLIST, removed),
		count: 'phrase_playlist',
	},
	commentVote: {
		table: 'comment_upvote',
		key: { comment_id: VOTED_COMMENT, uid: A },
		adder: memberA,
		parent: {
			table: 'request_comment',
			column: 'id',
			id: VOTED_COMMENT,
			flag: 'deleted',
		},
		async stageParent(db, removed) {
			await stageRequest(db, REQUEST, false)
			await stageComment(db, VOTED_COMMENT, B, removed)
		},
		count: 'request_comment',
	},
}

const kindOf = (st: State) => KINDS[st.table]
const onTable = (st: State) => st.table !== 'none'
const at = (table: string, over: State = {}): State => ({
	table,
	parent: 'live',
	link: 'none',
	...over,
})

const where = (key: Record<string, string>) =>
	Object.keys(key)
		.map((c) => `${c} = '${key[c]}'`)
		.join(' and ')

// The statement A's client sends to add the link; the uid or added_by column
// takes its default, auth.uid().
function addSql(kind: Kind) {
	const cols = { ...kind.key, ...kind.extra }
	delete (cols as Record<string, unknown>).uid
	const names = Object.keys(cols).map((c) => `"${c}"`)
	const values = Object.values(cols).map((v) =>
		typeof v === 'number' ? String(v) : `'${v}'`
	)
	return `insert into ${kind.table} (${names.join(', ')}) values (${values.join(', ')})`
}

async function stageLink(db: AdminDb, kind: Kind) {
	const row: Record<string, unknown> = { ...kind.key, ...kind.extra }
	if (
		kind.table === 'comment_phrase_link' ||
		kind.table === 'playlist_phrase_link'
	)
		Object.assign(row, { id: LINK, uid: A })
	if (kind.table === 'phrase_tag') Object.assign(row, { id: LINK, added_by: A })
	if (kind.table === 'message_tag_link') Object.assign(row, { id: LINK })
	const names = Object.keys(row).map((c) => `"${c}"`)
	const marks = names.map((_, i) => `$${i + 1}`)
	await db.query(
		`insert into ${kind.table} (${names.join(', ')}) values (${marks.join(', ')})`,
		Object.values(row)
	)
}

async function stageKind(db: AdminDb, st: State) {
	const kind = kindOf(st)
	if (!kind) return
	await db.withoutTriggers(async () => {
		await kind.stageParent(db, st.parent === 'removed')
		if (st.link === 'there') await stageLink(db, kind)
	})
}

const remove = (db: ActorDb, st: State) =>
	db(`delete from ${kindOf(st).table} where ${where(kindOf(st).key)}`)

const liveLinks = async (db: AdminDb, kind: Kind) =>
	Number(
		(
			await db.query(
				`select count(*) as n from ${kind.table} where ${where(kind.key)} and not deleted`
			)
		).rows[0].n
	)

const countOf = async (db: AdminDb, kind: Kind) =>
	(
		await db.query(`select upvote_count from ${kind.count} where id = $1`, [
			kind.parent.id,
		])
	).rows[0]?.upvote_count as number | undefined

const AHEAD = `now() + interval '100 years'`

const probes: Array<Probe> = [
	{
		name: 'Add the same link twice',
		intent: 'A link joins two rows once.',
		from: at('commentPhrase'),
		consequence:
			'The same phrase shows twice on a comment or a playlist, and removing one copy leaves the other.',
		async run(step, db) {
			let doubled = 0
			for (const [name, kind] of Object.entries(KINDS)) {
				if (name !== 'commentPhrase') await stageKind(db, at(name))
				await step(kind.adder, `adds a ${kind.table} row`, addSql(kind))
				await step(kind.adder, 'adds the same one again', addSql(kind))
				if ((await liveLinks(db, kind)) > 1) doubled++
			}
			return doubled === 0
		},
	},
	{
		name: 'Tag a phrase with a tag of another language',
		intent: 'A tag is in its phrase’s language.',
		from: at('phraseTag'),
		consequence: 'A phrase is listed under a tag of another language.',
		async run(step, db) {
			await db.query(`update tag set lang = 'spa' where id = $1`, [TAG])
			return !(
				await step(
					memberA,
					'tags a Konkani phrase with a Spanish tag',
					addSql(KINDS.phraseTag)
				)
			).ok
		},
	},
	{
		name: 'Remove a comment that has a phrase',
		intent:
			'Removing a row leaves its links where they are, so undoing the removal gets the row back whole.',
		from: at('commentPhrase', { link: 'there' }),
		consequence:
			'Removing a comment marks its phrase links removed as well, so an admin who undoes the removal gets the comment back without its phrases.',
		async run(step, db) {
			await step(
				memberA,
				'removes their comment',
				`update request_comment set deleted = true where id = $1`,
				[PARENT]
			)
			return (await liveLinks(db, KINDS.commentPhrase)) === 1
		},
	},
	{
		name: 'Upvote and take it back',
		intent:
			'The count stored on a request, a playlist or a comment follows its upvote rows.',
		from: at('requestVote'),
		consequence:
			'The number shown is not the number of people upvoting. Other people’s upvote rows are private, so nobody can see it is wrong.',
		async run(step, db) {
			let wrong = 0
			for (const name of ['requestVote', 'playlistVote', 'commentVote']) {
				const kind = KINDS[name]
				if (name !== 'requestVote') await stageKind(db, at(name))
				const before = await countOf(db, kind)
				await step(memberA, `upvotes B's ${kind.count} row`, addSql(kind))
				if ((await countOf(db, kind)) !== (before ?? 0) + 1) wrong++
				await step(
					memberA,
					'takes the upvote back',
					`delete from ${kind.table} where ${where(kind.key)}`
				)
				if ((await countOf(db, kind)) !== before) wrong++
			}
			return wrong === 0
		},
	},
	{
		name: 'Attach a phrase to a comment under the wrong request',
		intent: "A phrase link's request is its comment's request.",
		from: at('commentPhrase'),
		consequence:
			'The link row names one request, and its comment belongs to another.',
		async run(step, db) {
			await db.withoutTriggers(() => stageRequest(db, PARENT, false))
			return !(
				await step(
					memberA,
					'links a phrase to their comment, naming a different request',
					`insert into comment_phrase_link (comment_id, request_id, phrase_id) values ($1, $2, $3)`,
					[PARENT, PARENT, PHRASE]
				)
			).ok
		},
	},
	{
		name: 'Attach more than four phrases',
		intent: 'A comment carries at most four phrases.',
		from: at('commentPhrase'),
		consequence:
			'The limit lives in create_comment_with_phrases, and a direct insert does not pass through it.',
		async run(step, db) {
			const phrases = (await db.query(`select id from phrase limit 5`)).rows
			for (const p of phrases)
				await step(
					memberA,
					'links one more phrase to their comment',
					`insert into comment_phrase_link (comment_id, request_id, phrase_id) values ($1, $2, $3)`,
					[PARENT, REQUEST, p.id]
				)
			const n = (
				await db.query(
					`select count(*)::int as n from comment_phrase_link where comment_id = $1 and not deleted`,
					[PARENT]
				)
			).rows[0].n
			return n <= 4
		},
	},
	{
		name: "Move a phrase link onto someone else's playlist",
		intent: 'A phrase link stays on the playlist it was added to.',
		from: at('playlistPhrase', { link: 'there' }),
		consequence: 'A phrase appears on a playlist nobody added it to.',
		async run(step, db) {
			await db.withoutTriggers(() => stagePlaylist(db, VOTED_PLAYLIST, false))
			const o = await step(
				memberA,
				"moves their link to another of B's playlists",
				`update playlist_phrase_link set playlist_id = $1 where id = $2`,
				[VOTED_PLAYLIST, LINK]
			)
			return !(o.ok && o.rows > 0)
		},
	},
	{
		name: 'Create a request, a playlist and a comment',
		intent:
			'The creator’s upvote is implicit and counts: no row is written for it, and a new request, playlist or comment shows 1.',
		from: at('requestVote'),
		consequence:
			'A new row leaves its creator out of its count, or keeps the creator’s upvote as a row they can take back.',
		async run(step, db) {
			// B's request, for the comment to go under.
			await stageKind(db, at('commentVote'))
			const made = [
				{
					kind: KINDS.requestVote,
					id: 'a71a5000-0000-4000-8000-000000000977',
					sql: `insert into phrase_request (id, requester_uid, lang, prompt) values ($1, '${B}', '${LANG}', 'State atlas request')`,
				},
				{
					kind: KINDS.playlistVote,
					id: 'a71a5000-0000-4000-8000-000000000978',
					sql: `insert into phrase_playlist (id, title, lang) values ($1, 'State atlas playlist', '${LANG}')`,
				},
			]
			let wrong = 0
			// The app makes a comment through create_comment_with_phrases.
			await step(
				memberB,
				'comments on their request',
				`select create_comment_with_phrases($1, 'State atlas new comment', null, '{}')`,
				[REQUEST]
			)
			made.push({
				kind: KINDS.commentVote,
				id: (
					await db.query(
						`select id from request_comment where content = 'State atlas new comment'`
					)
				).rows[0]?.id,
				sql: '',
			})
			for (const m of made) {
				if (m.sql)
					await step(memberB, `creates a ${m.kind.count} row`, m.sql, [m.id])
				const column = Object.keys(m.kind.key)[0]
				const rows = (
					await db.query(
						`select count(*)::int as n from ${m.kind.table} where ${column} = $1`,
						[m.id]
					)
				).rows[0].n
				const count = (
					await db.query(
						`select upvote_count from ${m.kind.count} where id = $1`,
						[m.id]
					)
				).rows[0]?.upvote_count
				if (rows !== 0 || count !== 1) wrong++
			}
			return wrong === 0
		},
	},
	{
		name: 'Upvote or unvote your own',
		intent:
			'The creator cannot upvote or unvote their own request, playlist or comment.',
		from: at('requestVote'),
		consequence:
			'The creator counts twice on their own row, or takes their implicit upvote away.',
		async run(step, db) {
			await stageKind(db, at('playlistVote'))
			await stageKind(db, at('commentVote'))
			let passed = 0
			for (const name of ['requestVote', 'playlistVote', 'commentVote']) {
				const kind = KINDS[name]
				const column = Object.keys(kind.key)[0]
				const voted = await step(
					memberB,
					`upvotes their own ${kind.count} row`,
					`insert into ${kind.table} (${column}) values ($1)`,
					[kind.parent.id]
				)
				if (voted.ok) passed++
				// A row as the auto-upvote trigger writes it today.
				await db.query(
					`insert into ${kind.table} (${column}, uid) values ($1, $2) on conflict do nothing`,
					[kind.parent.id, B]
				)
				const unvoted = await step(
					memberB,
					`takes back their upvote on their own ${kind.count} row`,
					`delete from ${kind.table} where ${column} = $1 and uid = $2`,
					[kind.parent.id, B]
				)
				if (unvoted.ok && unvoted.rows > 0) passed++
			}
			return passed === 0
		},
	},
	{
		name: 'Set a count by hand',
		intent:
			'The count stored on a request, a playlist or a comment follows its upvote rows.',
		from: at('requestVote'),
		consequence:
			'The owner of a request, a playlist or a comment can set its count to anything.',
		async run(step, db) {
			await stageKind(db, at('playlistVote'))
			await stageKind(db, at('commentVote'))
			let set = 0
			for (const name of ['requestVote', 'playlistVote', 'commentVote']) {
				const kind = KINDS[name]
				await step(
					memberB,
					`sets the count on their ${kind.count} row`,
					`update ${kind.count} set upvote_count = 99 where id = $1`,
					[kind.parent.id]
				)
				if ((await countOf(db, kind)) === 99) set++
			}
			return set === 0
		},
	},
	{
		name: 'Rewrite id or created_at',
		intent: RULES.keys,
		from: at('commentPhrase', { link: 'there' }),
		consequence: 'Whoever added a link can rewrite when they added it.',
		async run(step, db) {
			for (const name of Object.keys(KINDS))
				if (name !== 'commentPhrase')
					await stageKind(db, at(name, { link: 'there' }))
			return (
				(await rewriteKeys(
					step,
					db,
					Object.values(KINDS).map((kind) => ({
						table: kind.table,
						actor: kind.adder,
						key: kind.key,
					}))
				)) === 0
			)
		},
	},
	{
		name: 'Stamp a new link in the future',
		intent: RULES.stamp,
		from: at('commentPhrase'),
		consequence:
			'A link stamped in the future sorts first until that time comes.',
		async run(step, db) {
			let kept = 0
			for (const [name, kind] of Object.entries(KINDS)) {
				if (name !== 'commentPhrase') await stageKind(db, at(name))
				const sql = addSql(kind).replace(
					/\) values \((.*)\)$/,
					`, created_at) values ($1, ${AHEAD}) returning ${Object.keys(kind.key).join(', ')}`
				)
				if (await futureStamp(step, db, kind.adder, kind.table, sql, [])) kept++
			}
			return kept === 0
		},
	},
]

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	stage: stageKind,

	async read(db, before) {
		const kind = kindOf(before)
		if (!kind) return before
		const parent = (
			await db.query(
				`select ${kind.parent.flag} as removed from ${kind.parent.table} where ${kind.parent.column} = $1`,
				[kind.parent.id]
			)
		).rows[0]
		return {
			...before,
			parent: parent?.removed ? 'removed' : 'live',
			link: (await liveLinks(db, kind)) > 0 ? 'there' : 'none',
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		AddA: {
			as: (st) => kindOf(st)?.adder ?? memberA,
			scope: onTable,
			run: (db, st) => db(addSql(kindOf(st))),
		},
		RemoveA: {
			as: (st) => kindOf(st)?.adder ?? memberA,
			scope: onTable,
			run: remove,
		},
		RemoveAdmin: { as: () => admin, scope: onTable, run: remove },
		RemoveB: { as: () => memberB, scope: onTable, run: remove },
	},

	offSpec: {
		AddGuest: {
			intent: 'Guests cannot add public content.',
			as: () => guest,
			scope: onTable,
			run: (db, st) => db(addSql(kindOf(st))),
		},
	},

	probes,
	// Two tabs send the same upvote at once, from today's adapters; their own
	// rows are outside this model, so each ends in the state it started from.
	async races(connect, tools) {
		const own = (table: string, on: string) => (r: RaceResult) => ({
			...r,
			title: `${r.title}, on a ${on}`,
			after: at(table),
		})
		const requests = await requestRaces(
			'insert into phrase_request_upvote (request_id, uid) values ($1, $2)',
			'delete from phrase_request_upvote where request_id = $1'
		)(connect, tools)
		const playlists = await playlistRaces(
			'insert into phrase_playlist_upvote (playlist_id, uid) values ($1, $2)',
			'delete from phrase_playlist_upvote where playlist_id = $1'
		)(connect, tools)
		return [
			...requests.map(own('requestVote', 'request')),
			...playlists.map(own('playlistVote', 'playlist')),
		]
	},
} satisfies Adapter
