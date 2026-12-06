import type { Adapter, Actor, State } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const LANG = 'kok'
const PHRASE = 'a417afc8-6c80-4589-a314-55ac756b28f1'
const REQ = 'a71a5000-0000-4000-8000-000000000940'
const MSG = 'a71a5000-0000-4000-8000-000000000941'
const COMMENT = 'a71a5000-0000-4000-8000-000000000942'
const [LESS, MORE] = [A, B].toSorted()

const asA = (st: State): Actor => ({
	name: 'A',
	sub: A,
	anonymous: st.kindA === 'guest',
})
const memberA: Actor = { name: 'A', sub: A }
const memberB: Actor = { name: 'B', sub: B }

const at = (over: State = {}): State => ({
	profile: 'needs',
	kindA: 'member',
	...over,
})

// The client writes back the whole flags object from its copy.
const DONE = JSON.stringify({ 'needs-onboarding': false })

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	// A's seeded profile has the flag set, no username and no languages.
	async stage(db, st) {
		await db.withoutTriggers(async () => {
			if (st.profile === 'none')
				await db.query(`delete from user_profile where uid = $1`, [A])
			else
				await db.query(
					`update user_profile set username = null, languages_known = '[]', flags = $2 where uid = $1`,
					[A, JSON.stringify({ 'needs-onboarding': st.profile === 'needs' })]
				)
		})
	},

	async read(db, before) {
		const row = (
			await db.query(
				`select flags->'needs-onboarding' as needs from user_profile where uid = $1`,
				[A]
			)
		).rows[0]
		return {
			...before,
			profile: !row ? 'none' : row.needs === true ? 'needs' : 'done',
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		FinishA: {
			as: asA,
			run: (db) =>
				db(
					`update user_profile set username = 'stateatlasa', languages_known = $2, updated_at = now(), flags = $3 where uid = $1`,
					[A, JSON.stringify([{ lang: 'eng', level: 'fluent' }]), DONE]
				),
		},
		DismissA: {
			as: asA,
			run: (db) =>
				db(`update user_profile set flags = $2 where uid = $1`, [A, DONE]),
		},
	},

	offSpec: {
		ReflagA: {
			intent:
				'Open question (section 13, "Decide"): whether a user can set the onboarding flag back to true.',
			as: asA,
			run: (db) =>
				db(`update user_profile set flags = $2 where uid = $1`, [
					A,
					JSON.stringify({ 'needs-onboarding': true }),
				]),
		},
		EraseProfileA: {
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md). The app has no way to delete a profile.',
			as: asA,
			run: (db) => db(`delete from user_profile where uid = $1`, [A]),
		},
		RecreateProfileA: {
			intent:
				'Only handle_new_user creates a profile: migration 20260520120000 says there is no longer any client-side profile creation and the client only ever updates the row.',
			as: asA,
			scope: (st) => st.profile === 'none',
			run: (db) => db(`insert into user_profile (uid) values ($1)`, [A]),
		},
		ClearFlagForA: {
			intent: "Nobody changes another person's profile.",
			as: () => memberB,
			run: (db) =>
				db(`update user_profile set flags = $2 where uid = $1`, [A, DONE]),
		},
	},

	tables: [
		{
			table: 'user_profile',
			actor: memberA,
			update: {
				from: at(),
				where: { uid: A },
				// /getting-started, the nudge, and profile and display settings.
				declared: [
					'username',
					'languages_known',
					'updated_at',
					'flags',
					'avatar_path',
					'font_preference',
					'review_answer_mode',
					'sound_enabled',
				],
			},
			deletes: false,
		},
	],

	probes: [
		{
			name: 'A guest picks a username by re-creating the profile',
			intent:
				'A guest cannot choose a username or a photo (docs/database.md, Anonymous users: a column that shows on public_profile belongs in guard_anonymous_profile). The trigger fires before update only.',
			from: at({ kindA: 'guest' }),
			consequence:
				'The guest’s username and photo show on public_profile. The update with the same values is refused, so the guard is only on the path the app takes.',
			async run(step, admin) {
				const guest: Actor = { name: 'A', sub: A, anonymous: true }
				const update = await step(
					guest,
					'sets a username by update',
					`update user_profile set username = 'stateatlasguest' where uid = $1`,
					[A]
				)
				const erase = await step(
					guest,
					'deletes their own profile',
					`delete from user_profile where uid = $1`,
					[A]
				)
				const insert = await step(
					guest,
					'inserts it again with a username and a photo',
					`insert into user_profile (uid, username, avatar_path, flags) values ($1, 'stateatlasguest', 'state-atlas/a.png', '{}')`,
					[A]
				)
				const shown = (
					await admin.query(
						`select count(*)::int as n from public_profile where uid = $1 and username = 'stateatlasguest' and avatar_path is not null`,
						[A]
					)
				).rows[0].n as number
				return !(!update.ok && erase.ok && insert.ok && shown === 1)
			},
		},
		{
			name: 'A deletes their own profile, and what goes with it',
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md).',
			from: at({ profile: 'done' }),
			consequence:
				'Deleting the profile cascades: A’s deck and cards, A’s request and B’s comment on it, the chat message between A and B, and their friendship history all go, B’s rows included.',
			async run(step, admin) {
				const made = []
				made.push(
					await step(
						memberA,
						'starts a deck',
						`insert into user_deck (lang) values ($1)`,
						[LANG]
					)
				)
				made.push(
					await step(
						memberA,
						'adds a card',
						`insert into user_card (phrase_id, lang, status, direction) values ($1, $2, 'active', 'forward')`,
						[PHRASE, LANG]
					)
				)
				made.push(
					await step(
						memberA,
						'posts a request',
						`insert into phrase_request (id, requester_uid, lang, prompt) values ($1, $2, $3, 'State atlas request')`,
						[REQ, A, LANG]
					)
				)
				made.push(
					await step(
						memberB,
						'comments on it',
						`insert into request_comment (id, request_id, uid, content) values ($1, $2, $3, 'State atlas comment by B')`,
						[COMMENT, REQ, B]
					)
				)
				made.push(
					await step(
						memberA,
						'invites B as a friend',
						`insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type, created_at) values ($1, $2, $3, $4, 'invite', now() - interval '2 hours')`,
						[A, B, LESS, MORE]
					)
				)
				made.push(
					await step(
						memberB,
						'accepts',
						`insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type, created_at) values ($1, $2, $3, $4, 'accept', now() - interval '1 hour')`,
						[B, A, LESS, MORE]
					)
				)
				made.push(
					await step(
						memberB,
						'sends A a message',
						`insert into chat_message (id, sender_uid, recipient_uid, lang, message_type, phrase_id) values ($1, $2, $3, $4, 'recommendation', $5)`,
						[MSG, B, A, LANG, PHRASE]
					)
				)
				const out = await step(
					memberA,
					'deletes their own profile',
					`delete from user_profile where uid = $1`,
					[A]
				)
				const left = (
					await admin.query(
						`select (select count(*) from request_comment where id = $1)::int
							+ (select count(*) from chat_message where id = $2)::int
							+ (select count(*) from friend_request_action where uid_less = $3 and uid_more = $4)::int
							+ (select count(*) from user_deck where uid = $5)::int as n`,
						[COMMENT, MSG, LESS, MORE, A]
					)
				).rows[0].n as number
				return !(made.every((o) => o.ok) && out.ok && left === 0)
			},
		},
	],
} satisfies Adapter
