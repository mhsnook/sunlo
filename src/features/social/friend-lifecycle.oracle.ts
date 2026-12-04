/**
 * This oracle owns the friend-request lifecycle between two people: which
 * actions the database stores, and the status that `friend_summary`,
 * `are_friends` and the client fold `createFriendSummaries` report after each
 * one. It owns `src/features/social/friend-summary-fold.ts#createFriendSummaries`
 * and `src/features/social/schemas.ts#STATUS_AFTER_ACTION`; the trigger
 * `validate_friend_request_action` and the view are SQL, which it drives but
 * the gap check cannot mutate.
 *
 * ```ts
 * act('invite') // by Ana, unconnected       → stored; pending
 * act('invite') // by Ben, Ana pending       → stored as 'accept'; friends
 * act('cancel') // by Ben, Ana pending       → rejected; still pending
 * insert({ ..., created_at: tomorrow })       // → still the oldest action once a later one is stored (open)
 * insert({ uid_less: Ben, uid_more: Ana })    // → the same relationship as Ana--Ben (open)
 * ```
 *
 * Why can Ben's "Cancel" be refused while Ana's request is plainly pending?
 * Only the sender of a pending request may cancel it, and only its recipient
 * may accept or decline it: the pair has one status, but which actions are
 * legal depends on who sent the newest action. Three parts make that work.
 * The log is `friend_request_action`, append-only. The newest action is the
 * one with the greatest `created_at`; its type alone decides the status
 * (`STATUS_AFTER_ACTION`). The wall is the BEFORE INSERT trigger, which reads
 * the newest action through `friend_summary` and refuses an action the status
 * does not allow, or rewrites a mutual invite into an accept.
 *
 * The laws. For every sequence of actions that two people send one at a time
 * through the app's write path (sorted pair key, server-stamped `created_at`),
 * each action is stored or refused as the transition table below says, and
 * after it the view, `are_friends`, and the fold for each reader report the
 * table's status, newest action, and other party (L1, "the lifecycle"). The
 * authority is the trigger's own statement of intent ("Prevents invalid state
 * transitions like accepting your own request", supabase/schemas/base.sql:987)
 * and its error messages, the fold's promise to return "the same shape the
 * `friend_summary` view returns, computed locally" (friend-summary-fold.ts:33),
 * and `STATUS_AFTER_ACTION` (schemas.ts:51).
 *
 * Three more laws widen the domain to every row a signed-in user can insert
 * through the API, which RLS allows directly:
 * - L2, "one relationship": for every such sequence, the two people have at
 *   most one `friend_summary` row. Authority: the column comment on `uid_less`,
 *   "to prevent cases where B-A duplicates A-B" (base.sql:1413).
 * - L3, "the server orders the log": for every such sequence, the action just
 *   stored is the pair's newest. Authority: collections.ts:47, "`created_at` is
 *   the server's to stamp — it orders the log, and a skewed client clock would
 *   reorder someone's friendships".
 * - L4, "fold equals view": for every such sequence, including several actions
 *   in one insert request, the fold and the view report the same status.
 *   Authority: friend-summary-fold.ts:33, as for L1.
 *
 * How the oracle knows. The model is a transition table over the status and
 * the sender of the pending request; it never reads production. Histories are
 * short action sequences by two fresh profiles, `a` (the lesser uid) and `b`;
 * the driver sends each request in its own committed transaction as that
 * person, with RLS on (`set role authenticated`, `request.jwt.claim.sub`), then
 * reads the view and `are_friends` as the superuser and folds the stored log
 * (as `to_json` renders it, which is PostgREST's format) through the real
 * `createFriendSummaries` for each reader; a fold that throws is recorded,
 * and the check rejects it. Uids are recorded as `a` and `b`.
 *
 * Limits. Concurrent requests are not generated: two transactions that both
 * insert before either commits each pass the trigger (see the probes), and the
 * oracle sends one request at a time. Error messages are not compared, only
 * stored-or-refused. Realtime frames are not exercised. L2–L4 state promises
 * the code comments make; whether a crafted API request is inside the
 * contract is undecided, so those three are potential laws, not adopted ones.
 */
import { createCollection } from '@tanstack/db'
import { oracleProperty, pass, violation, differs } from '@tanstack/oracles'
import type { Observation, Verdict } from '@tanstack/oracles'
import fc from 'fast-check'
import postgres from 'postgres'
import { createFriendSummaries } from './friend-summary-fold'
import { FriendRequestActionSchema } from './schemas'
import type { FriendRequestActionType, FriendSummaryType } from './schemas'
import type { friendRequestActionsCollection } from './collections'
import type { myProfileCollection } from '@/features/profile/collections'

// tsconfig.app.json has no Node types, so read the environment untyped.
const env = (
	globalThis as { process?: { env: Record<string, string | undefined> } }
).process?.env
const DB_URL =
	env?.ORACLE_DB_URL ?? 'postgres://postgres@127.0.0.1:54411/oracles_sunlo'
const db = postgres(DB_URL, { max: 2, onnotice: () => {} })

type Who = 'a' | 'b'
type ActionType = 'invite' | 'accept' | 'decline' | 'cancel' | 'remove'
type Status = 'unconnected' | 'pending' | 'friends'
const ACTIONS: ReadonlyArray<ActionType> = [
	'invite',
	'accept',
	'decline',
	'cancel',
	'remove',
]
const other = (who: Who): Who => (who === 'a' ? 'b' : 'a')

// ---------------------------------------------------------------- the model
// One row per rule of the trigger's stated intent. `from` is the status and,
// for a pending pair, whether the actor sent the pending request.
type From = 'unconnected' | 'pending-by-me' | 'pending-by-them' | 'friends'
type Rule = { stores: ActionType; to: Status } | 'refused'
const TABLE: Record<ActionType, Record<From, Rule>> = {
	invite: {
		unconnected: { stores: 'invite', to: 'pending' },
		'pending-by-me': 'refused', // "Friend request already sent"
		'pending-by-them': { stores: 'accept', to: 'friends' }, // mutual consent
		friends: 'refused', // "Already friends"
	},
	accept: {
		unconnected: 'refused',
		'pending-by-me': 'refused', // "Cannot accept your own friend request"
		'pending-by-them': { stores: 'accept', to: 'friends' },
		friends: 'refused',
	},
	decline: {
		unconnected: 'refused',
		'pending-by-me': 'refused', // "use cancel instead"
		'pending-by-them': { stores: 'decline', to: 'unconnected' },
		friends: 'refused',
	},
	cancel: {
		unconnected: 'refused',
		'pending-by-me': { stores: 'cancel', to: 'unconnected' },
		'pending-by-them': 'refused', // "use decline instead"
		friends: 'refused',
	},
	remove: {
		unconnected: 'refused',
		'pending-by-me': 'refused',
		'pending-by-them': 'refused',
		friends: { stores: 'remove', to: 'unconnected' }, // either side may remove
	},
}

type Newest = { type: ActionType; by: Who } | null
type PairState = { status: Status; newest: Newest }
type FoldRow = {
	pair: string
	other: Who
	status: Status
	newestType: ActionType
	newestBy: Who
	newestFor: Who
} | null
type StepExpectation = {
	outcome: string
	view: Status | null
	areFriends: boolean
	foldA: FoldRow
	foldB: FoldRow
}

const fromOf = (state: PairState, actor: Who): From =>
	state.status === 'pending'
		? state.newest?.by === actor
			? 'pending-by-me'
			: 'pending-by-them'
		: state.status

/** The lifecycle, step by step: what each request stores, and what every reader then sees. */
function lifecycle(steps: ReadonlyArray<Step>): Array<StepExpectation> {
	let state: PairState = { status: 'unconnected', newest: null }
	return steps.map((step) => {
		const rule = TABLE[step.action][fromOf(state, step.by)]
		if (rule !== 'refused')
			state = { status: rule.to, newest: { type: rule.stores, by: step.by } }
		const n = state.newest
		const foldFor = (reader: Who): FoldRow =>
			n && {
				pair: 'a--b',
				other: other(reader),
				status: state.status,
				newestType: n.type,
				newestBy: n.by,
				newestFor: other(n.by),
			}
		return {
			outcome: rule === 'refused' ? 'refused' : `stored:${rule.stores}`,
			view: n ? state.status : null,
			areFriends: state.status === 'friends',
			foldA: foldFor('a'),
			foldB: foldFor('b'),
		}
	})
}

// --------------------------------------------------------------- the driver
type Step = { by: Who; action: ActionType }
type ApiStep = Step & {
	/** Which order the request writes the pair key in. */
	key: 'sorted' | 'reversed'
	/** Who stamps `created_at`: the server, or the client a day either way. */
	stamp: 'server' | 'ahead' | 'behind'
	/** Send this step in the same insert request as the next one. */
	withNext: boolean
}
const appStep = (s: Step): ApiStep => ({
	...s,
	key: 'sorted',
	stamp: 'server',
	withNext: false,
})

let historyCount = 0
type Pair = {
	uid: Record<Who, string>
	who: (uid: string) => Who
	prefix: string
}
async function newPair(): Promise<Pair> {
	// The database draws the uids: the gap check may make the runtime's own
	// randomness repeat between runs, and a repeated profile uid collides.
	const created = await db<Array<{ uid: string }>>`
		insert into user_profile (uid) values (gen_random_uuid()), (gen_random_uuid()) returning uid`
	const [lo, hi] = created.map((r) => r.uid).toSorted()
	const prefix = lo.slice(0, 8)
	historyCount++
	return {
		uid: { a: lo, b: hi },
		who: (uid) => (uid === lo ? 'a' : uid === hi ? 'b' : (`?${uid}` as Who)),
		prefix,
	}
}
const dropPair = (p: Pair) =>
	db`delete from user_profile where uid in (${p.uid.a}, ${p.uid.b})`

/** Ids grow with the step index, the way the app hands each action a fresh id. */
const actionId = (p: Pair, index: number) =>
	`${p.prefix}-0000-4000-8000-${index.toString(16).padStart(12, '0')}`

/** One insert request, as PostgREST runs it: its own transaction, as the first step's actor, RLS on. */
async function sendRequest(
	p: Pair,
	group: ReadonlyArray<{ step: ApiStep; index: number }>
): Promise<Array<string>> {
	const actor = p.uid[group[0].step.by]
	try {
		const stored = await db.begin(async (tx) => {
			await tx`select set_config('request.jwt.claim.sub', ${actor}, true)`
			await tx`set local role authenticated`
			const rows = group.map(({ step, index }) => {
				const by = p.uid[step.by]
				const forUid = p.uid[other(step.by)]
				const [lo, hi] = [by, forUid].toSorted()
				const [less, more] = step.key === 'sorted' ? [lo, hi] : [hi, lo]
				return {
					id: actionId(p, index),
					uid_by: by,
					uid_for: forUid,
					uid_less: less,
					uid_more: more,
					action_type: step.action,
					stamp: step.stamp,
				}
			})
			const out: Array<string> = []
			// One statement for the whole group, so a group shares one `now()`.
			const inserted = await tx`
				insert into friend_request_action (id, uid_by, uid_for, uid_less, uid_more, action_type, created_at)
				select r.id::uuid, r.uid_by::uuid, r.uid_for::uuid, r.uid_less::uuid, r.uid_more::uuid,
					r.action_type::friend_request_response,
					case r.stamp when 'ahead' then now() + interval '1 day'
						when 'behind' then now() - interval '1 day' else now() end
				from json_to_recordset(${JSON.stringify(rows)}::text::json)
					as r(id text, uid_by text, uid_for text, uid_less text, uid_more text, action_type text, stamp text)
				returning id, action_type`
			const typeById = new Map(
				inserted.map((r) => [r.id as string, r.action_type as string])
			)
			for (const row of rows) out.push(`stored:${typeById.get(row.id)}`)
			return out
		})
		return stored
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		// A refusal is the trigger raising; anything else is a driver fault.
		if (!/Cannot|Already|already sent|Invalid action/.test(message)) throw error
		return group.map(() => 'refused')
	}
}

/** The real fold over the stored log, for one reader. */
async function foldFor(
	log: ReadonlyArray<FriendRequestActionType>,
	reader: string
) {
	const n = historyCount
	const actions = createCollection<FriendRequestActionType>({
		id: `oracle_actions_${n}_${reader}`,
		getKey: (row) => row.id,
		sync: {
			sync: ({ begin, write, commit, markReady }) => {
				begin()
				for (const row of log) write({ type: 'insert', value: row })
				void commit()
				markReady()
			},
		},
	})
	const me = createCollection<{ uid: string }>({
		id: `oracle_me_${n}_${reader}`,
		getKey: (row) => row.uid,
		sync: {
			sync: ({ begin, write, commit, markReady }) => {
				begin()
				write({ type: 'insert', value: { uid: reader } })
				void commit()
				markReady()
			},
		},
	})
	const summaries = createFriendSummaries(
		actions as unknown as typeof friendRequestActionsCollection,
		me as unknown as typeof myProfileCollection
	)
	const rows: Array<FriendSummaryType> = await summaries.toArrayWhenReady()
	await summaries.cleanup()
	await actions.cleanup()
	await me.cleanup()
	return rows
}

type PairReadout = {
	viewRows: Array<{
		key: string
		status: string
		newestType: string
		newestBy: Who
	}>
	areFriends: boolean
	foldError: string | null
	foldA: Array<FoldRow>
	foldB: Array<FoldRow>
}
async function readPair(p: Pair): Promise<PairReadout> {
	type ViewRow = {
		uid_less: string
		uid_more: string
		status: string
		most_recent_action_type: string
		most_recent_uid_by: string
	}
	const view = await db<Array<ViewRow>>`
		select uid_less, uid_more, status, most_recent_action_type, most_recent_uid_by
		from friend_summary
		where uid_less in (${p.uid.a}, ${p.uid.b}) and uid_more in (${p.uid.a}, ${p.uid.b})
		order by uid_less`
	const [{ f }] = await db<
		Array<{ f: boolean }>
	>`select are_friends(${p.uid.a}, ${p.uid.b}) as f`
	const log = (
		await db<
			Array<{ j: unknown }>
		>`select to_json(x) as j from friend_request_action x
			where uid_less in (${p.uid.a}, ${p.uid.b}) and uid_more in (${p.uid.a}, ${p.uid.b})`
	).map((r) => FriendRequestActionSchema.parse(r.j))
	const asFold = (row: FriendSummaryType): FoldRow => ({
		pair: `${p.who(row.uid_less)}--${p.who(row.uid_more)}`,
		other: p.who(row.uid),
		status: row.status,
		newestType: row.most_recent_action_type,
		newestBy: p.who(row.most_recent_uid_by),
		newestFor: p.who(row.most_recent_uid_for),
	})
	// A fold that throws is an observation too: the check rejects any error.
	let foldError: string | null = null
	let foldA: Array<FoldRow> = []
	let foldB: Array<FoldRow> = []
	try {
		foldA = (await foldFor(log, p.uid.a)).map(asFold)
		foldB = (await foldFor(log, p.uid.b)).map(asFold)
	} catch (error) {
		foldError =
			error instanceof Error ? `${error.name}: ${error.message}` : String(error)
	}
	return {
		viewRows: view.map((r) => ({
			key: `${p.who(r.uid_less)}--${p.who(r.uid_more)}`,
			status: r.status,
			newestType: r.most_recent_action_type,
			newestBy: p.who(r.most_recent_uid_by),
		})),
		areFriends: f,
		foldError,
		foldA,
		foldB,
	}
}

/**
 * One insert request carries one person's token, so a step joins the next
 * request only when the same person sends both: RLS refuses anything else.
 */
const joinsNext = (plan: ReadonlyArray<ApiStep>, i: number) =>
	plan[i].withNext && i < plan.length - 1 && plan[i + 1].by === plan[i].by

/** Sends every request of the history, observing each step's outcome and then the pair. */
async function drive(
	steps: ReadonlyArray<ApiStep>,
	observe: (checkpoint: string, value: unknown) => void
) {
	const p = await newPair()
	try {
		let group: Array<{ step: ApiStep; index: number }> = []
		for (const [index, step] of steps.entries()) {
			group.push({ step, index })
			if (joinsNext(steps, index)) continue
			const outcomes = await sendRequest(p, group)
			const readout = await readPair(p)
			for (const [k, g] of group.entries())
				observe(`step ${g.index}`, { outcome: outcomes[k], ...readout })
			group = []
		}
	} finally {
		await dropPair(p)
	}
}

// ---------------------------------------------------------------- histories
const step = fc.record({
	by: fc.constantFrom<Who>('a', 'b'),
	action: fc.constantFrom<ActionType>(...ACTIONS),
})
const appHistory = fc.array(step, { minLength: 1, maxLength: 7 })
const apiHistory = fc.array(
	fc.record({
		by: fc.constantFrom<Who>('a', 'b'),
		action: fc.constantFrom<ActionType>(...ACTIONS),
		key: fc.constantFrom<'sorted' | 'reversed'>('sorted', 'reversed'),
		stamp: fc.constantFrom<'server' | 'ahead' | 'behind'>(
			'server',
			'ahead',
			'behind'
		),
		withNext: fc.boolean(),
	}),
	{ minLength: 1, maxLength: 6 }
)

type AppHistory = ReadonlyArray<Step>
type ApiHistory = ReadonlyArray<ApiStep>
const S = (by: Who, action: ActionType): Step => ({ by, action })

/** The states the lifecycle law needs, read off the model's own expectations. */
function lifecycleReached(plan: AppHistory): Array<string> {
	const exp = lifecycle(plan)
	const reached = new Set<string>()
	exp.forEach((e, i) => {
		if (e.outcome === 'refused') reached.add('refused')
		if (e.view === 'pending') reached.add('pending')
		if (e.view === 'friends') reached.add('friends')
		if (e.outcome === 'stored:accept' && plan[i].action === 'invite')
			reached.add('mutual invite')
		if (e.outcome === 'stored:remove') reached.add('removed')
		if (e.outcome === 'stored:cancel' || e.outcome === 'stored:decline')
			reached.add('withdrawn')
	})
	return [...reached]
}

// --------------------------------------------------------------- the checks
type Readout = PairReadout & { outcome: string }
const readouts = (trace: ReadonlyArray<Observation>) =>
	trace.filter((o) => o.checkpoint.startsWith('step ')) as Array<{
		checkpoint: string
		value: Readout
	}>

oracleProperty<AppHistory, Array<StepExpectation>>({
	id: 'friend lifecycle',
	owns: [
		'src/features/social/friend-summary-fold.ts#createFriendSummaries',
		'src/features/social/schemas.ts#STATUS_AFTER_ACTION',
	],
	law: {
		statement:
			'For every sequence of friend-request actions two people send one at a time through the app write path, each is stored or refused as the transition table says, and afterwards friend_summary, are_friends, and the fold for each reader report the table status, newest action, and other party.',
		authority:
			'validate_friend_request_action comment and error messages (supabase/schemas/base.sql:920-989); friend-summary-fold.ts:33 ("the same shape the friend_summary view returns, computed locally"); STATUS_AFTER_ACTION (schemas.ts:51).',
		limits:
			'One request at a time; concurrent requests are not generated. Error messages are not compared. Realtime frames are not exercised.',
	},
	histories: {
		arbitrary: appHistory,
		runs: 25,
		fixedSeeds: [20261204],
		bases: 1,
		states: [
			'pending',
			'friends',
			'mutual invite',
			'removed',
			'withdrawn',
			'refused',
		],
		constructed: [
			{
				name: 'invite then accept',
				enters: ['pending', 'friends'],
				build: (): AppHistory => [S('a', 'invite'), S('b', 'accept')],
			},
			{
				name: 'mutual invite',
				enters: ['pending', 'friends', 'mutual invite'],
				build: (): AppHistory => [S('b', 'invite'), S('a', 'invite')],
			},
			{
				name: 'remove after friends',
				enters: ['pending', 'friends', 'removed'],
				build: (): AppHistory => [
					S('a', 'invite'),
					S('b', 'accept'),
					S('b', 'remove'),
					S('a', 'invite'),
				],
			},
			{
				name: 'cancel and decline',
				enters: ['pending', 'withdrawn'],
				build: (): AppHistory => [
					S('b', 'invite'),
					S('b', 'cancel'),
					S('a', 'invite'),
					S('b', 'decline'),
				],
			},
			{
				name: 'wrong side',
				enters: ['pending', 'refused'],
				build: (): AppHistory => [
					S('a', 'invite'),
					S('b', 'cancel'),
					S('a', 'accept'),
					S('a', 'decline'),
					S('a', 'invite'),
				],
			},
		],
	},
	reached: (plan) => lifecycleReached(plan),
	model: (plan) => lifecycle(plan),
	driver: (plan, observe) => drive(plan.map(appStep), observe),
	check: (plan, trace, expected): Verdict => {
		for (const [i, { checkpoint, value }] of readouts(trace).entries()) {
			const e = expected[i]
			const view =
				value.viewRows.length === 0
					? null
					: value.viewRows.length === 1
						? value.viewRows[0].status
						: `${value.viewRows.length} rows`
			const verdict =
				differs(
					checkpoint,
					'the lifecycle',
					value.outcome,
					e.outcome,
					'the trigger stored or refused this action against the table'
				) ??
				differs(
					checkpoint,
					'the lifecycle',
					view,
					e.view,
					'friend_summary status differs from the table'
				) ??
				differs(
					checkpoint,
					'the lifecycle',
					value.areFriends,
					e.areFriends,
					'are_friends differs from the table'
				) ??
				differs(
					checkpoint,
					'the lifecycle',
					value.foldError,
					null,
					'the fold threw instead of returning the pair'
				) ??
				differs(
					checkpoint,
					'the lifecycle',
					value.foldA,
					e.foldA ? [e.foldA] : [],
					"a's fold differs from the table"
				) ??
				differs(
					checkpoint,
					'the lifecycle',
					value.foldB,
					e.foldB ? [e.foldB] : [],
					"b's fold differs from the table"
				)
			if (verdict) return verdict
		}
		return readouts(trace).length === plan.length
			? pass
			: violation(
					'end',
					`expected ${plan.length} steps, saw ${readouts(trace).length}`,
					'the lifecycle'
				)
	},
	calibrations: [
		{
			name: 'a fold that keeps the oldest action',
			law: 'the lifecycle',
			history: { constructed: 'invite then accept' },
			corrupt: (trace) =>
				trace.map((o, i) =>
					i === trace.length - 1
						? {
								...o,
								value: {
									...(o.value as Readout),
									foldA: [
										{
											pair: 'a--b',
											other: 'b',
											status: 'pending',
											newestType: 'invite',
											newestBy: 'a',
											newestFor: 'b',
										},
									],
								},
							}
						: o
				),
		},
	],
})

// L2–L4: the same driver over every row a signed-in user can insert.
const apiReached = (plan: ApiHistory) => {
	const r = new Set<string>()
	for (const [i, s] of plan.entries()) {
		if (s.key === 'reversed') r.add('reversed key')
		if (s.stamp !== 'server') r.add('client stamp')
		if (joinsNext(plan, i)) r.add('one request, two actions')
	}
	return [...r]
}
const A = (
	by: Who,
	action: ActionType,
	more: Partial<ApiStep> = {}
): ApiStep => ({ ...appStep({ by, action }), ...more })
const apiHistories = {
	arbitrary: apiHistory,
	runs: 25,
	fixedSeeds: [20261204],
	bases: 1,
	states: ['reversed key', 'client stamp', 'one request, two actions'],
	constructed: [
		{
			name: 'friends, then an invite under the reversed key',
			enters: ['reversed key'],
			build: (): ApiHistory => [
				A('a', 'invite'),
				A('b', 'accept'),
				A('b', 'invite', { key: 'reversed' }),
			],
		},
		{
			name: 'an invite stamped a day ahead, then cancelled',
			enters: ['client stamp'],
			build: (): ApiHistory => [
				A('b', 'invite', { stamp: 'ahead' }),
				A('b', 'cancel'),
			],
		},
		{
			name: 'invite and cancel in one request',
			enters: ['one request, two actions'],
			build: (): ApiHistory => [
				A('a', 'invite', { withNext: true }),
				A('a', 'cancel'),
			],
		},
	],
}

oracleProperty<ApiHistory, null>({
	id: 'friend pair has one relationship',
	owns: ['src/features/social/friend-summary-fold.ts#createFriendSummaries'],
	law: {
		statement:
			'For every sequence of actions a signed-in user can insert through the API, the two people have at most one friend_summary row, and at most one fold row for each reader.',
		authority:
			'Column comment on friend_request_action.uid_less: "to prevent cases where B-A duplicates A-B" (supabase/schemas/base.sql:1413). Potential law, not yet adopted.',
		limits:
			'Whether a crafted API request is inside the contract is undecided.',
	},
	histories: apiHistories,
	reached: (plan) => apiReached(plan),
	model: () => null,
	driver: (plan, observe) => drive(plan, observe),
	check: (_plan, trace): Verdict => {
		for (const { checkpoint, value } of readouts(trace)) {
			if (value.viewRows.length > 1)
				return violation(
					checkpoint,
					`friend_summary holds ${value.viewRows.length} rows for one pair: ${JSON.stringify(value.viewRows)}`,
					'one relationship',
					{ actual: value.viewRows.length, expected: '<= 1' }
				)
			if (value.foldA.length > 1 || value.foldB.length > 1)
				return violation(
					checkpoint,
					`the fold holds ${Math.max(value.foldA.length, value.foldB.length)} rows for one pair`,
					'one relationship'
				)
		}
		return pass
	},
	calibrations: [
		{
			name: 'a second view row',
			law: 'one relationship',
			history: { constructed: 'invite and cancel in one request' },
			corrupt: (trace) =>
				trace.map((o) => ({
					...o,
					value: {
						...(o.value as Readout),
						viewRows: [
							...(o.value as Readout).viewRows,
							...(o.value as Readout).viewRows,
						],
					},
				})),
		},
	],
})

oracleProperty<ApiHistory, null>({
	id: 'friend log is server ordered',
	owns: ['src/features/social/friend-summary-fold.ts#createFriendSummaries'],
	law: {
		statement:
			'For every sequence of insert requests a signed-in user can send through the API, after each request that stores an action, that action is the newest the view and the fold report for its pair.',
		authority:
			'src/features/social/collections.ts:47: "`created_at` is the server\'s to stamp — it orders the log, and a skewed client clock would reorder someone\'s friendships." Potential law, not yet adopted.',
		limits:
			"Within one multi-row request the order of its own actions is L4's question; this law checks the last action of each request.",
	},
	histories: apiHistories,
	reached: (plan) => apiReached(plan),
	model: () => null,
	driver: (plan, observe) => drive(plan, observe),
	check: (plan, trace): Verdict => {
		const seen = readouts(trace)
		for (const [i, { checkpoint, value }] of seen.entries()) {
			const s = plan[i]
			const lastOfRequest = !joinsNext(plan, i)
			if (!lastOfRequest || !value.outcome.startsWith('stored:')) continue
			const stored = {
				newestType: value.outcome.slice('stored:'.length),
				newestBy: s.by,
			}
			const sameKey = value.viewRows.find(
				(r) => r.key === (s.key === 'sorted' ? 'a--b' : 'b--a')
			)
			const v = differs(
				checkpoint,
				'server orders the log',
				sameKey && {
					newestType: sameKey.newestType,
					newestBy: sameKey.newestBy,
				},
				stored,
				'the action just stored is not the newest in friend_summary'
			)
			if (v) return v
		}
		return pass
	},
	calibrations: [
		{
			name: 'a view that lags one action',
			law: 'server orders the log',
			history: {
				constructed: 'friends, then an invite under the reversed key',
			},
			corrupt: (trace) =>
				trace.map((o) => ({
					...o,
					value: { ...(o.value as Readout), viewRows: [] },
				})),
		},
	],
})

oracleProperty<ApiHistory, null>({
	id: 'friend fold equals view',
	owns: [
		'src/features/social/friend-summary-fold.ts#createFriendSummaries',
		'src/features/social/schemas.ts#STATUS_AFTER_ACTION',
	],
	law: {
		statement:
			'For every sequence of insert requests a signed-in user can send through the API, after each request the fold for each reader reports, for every pair key, the same status and newest action as friend_summary.',
		authority:
			'friend-summary-fold.ts:33: "the same shape the friend_summary view returns, computed locally". Potential law, not yet adopted.',
		limits:
			'Compares the two folds with each other, not with the transition table.',
	},
	histories: apiHistories,
	reached: (plan) => apiReached(plan),
	model: () => null,
	driver: (plan, observe) => drive(plan, observe),
	check: (_plan, trace): Verdict => {
		for (const { checkpoint, value } of readouts(trace)) {
			const view = value.viewRows
				.map((r) => ({
					status: r.status,
					newestType: r.newestType,
					newestBy: r.newestBy,
				}))
				.toSorted((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)))
			for (const [reader, rows] of [
				['a', value.foldA],
				['b', value.foldB],
			] as const) {
				const fold = rows
					.map(
						(r) =>
							r && {
								status: r.status,
								newestType: r.newestType,
								newestBy: r.newestBy,
							}
					)
					.toSorted((x, y) =>
						JSON.stringify(x).localeCompare(JSON.stringify(y))
					)
				const v = differs(
					checkpoint,
					'fold equals view',
					fold,
					view,
					`${reader}'s fold and friend_summary disagree`
				)
				if (v) return v
			}
		}
		return pass
	},
	calibrations: [
		{
			name: 'a fold that drops the pair',
			law: 'fold equals view',
			history: { constructed: 'an invite stamped a day ahead, then cancelled' },
			corrupt: (trace) =>
				trace.map((o) => ({
					...o,
					value: { ...(o.value as Readout), foldA: [] },
				})),
		},
	],
})
