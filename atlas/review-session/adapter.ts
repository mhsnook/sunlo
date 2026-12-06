import type { ActorDb, Adapter, Actor, State } from 'state-atlas'

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const B = '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8'
const LANG = 'kok'
const DAY = '2026-11-30'
// The modelled card: A's forward card of a seeded kok phrase.
const PHRASE = 'a417afc8-6c80-4589-a314-55ac756b28f1'
// A second kok phrase A also holds a card of, for moving a review to it.
const OTHER_PHRASE = 'd9da12a0-18f3-4836-af4b-8ea9423848ca'
// The phrase with the lowest id, which the column probe on user_card_review
// moves a review to, and its language.
const FUZZ_PHRASE = '025301d1-00ef-45da-a1a0-d8382c4e5660'
const FUZZ_LANG = 'mar'
const MANIFEST = [`${PHRASE}:forward`]
const OTHER_MANIFEST = [`${OTHER_PHRASE}:forward`]
const id = (n: number) =>
	`a71a5000-0000-4000-8000-000000000${String(n).padStart(3, '0')}`
const STAGED_REVIEW = id(901)
const NEW_REVIEW = id(902)
const NEW_MILESTONE = id(903)
const SECOND_REVIEW = id(905)
// The client stamps created_at on milestones and reviews. Staged rows are
// from earlier in the session; an action happens after all of them.
const STAGED_AT = (minute: number) =>
	`${DAY}T10:${String(minute).padStart(2, '0')}:00Z`
const ACT_AT = `${DAY}T12:00:00Z`

const memberA: Actor = { name: 'A', sub: A }
const memberB: Actor = { name: 'B', sub: B }
const asA = () => memberA
const asB = () => memberB

const at = (over: State = {}): State => ({
	manifest: 'set',
	stage: 's1',
	rev: 'none',
	opens: 'yes',
	order: 'ok',
	swept: 'no',
	late: 'no',
	...over,
})

const rank = (s: string) => (s === 'none' ? 0 : Number(s.slice(1)))
const eventFor = (stage: number | null) =>
	stage === 5 ? 'session_completed' : 'stage_advanced'

type Milestone = { event: string; stage: number | null }
const started: Milestone = { event: 'session_started', stage: 1 }
const advanced = (stage: number | null): Milestone => ({
	event: eventFor(stage),
	stage,
})

// A log that reads back as the state: opens with session_started or not,
// a null milestone where the order is broken, and stage 2 then stage 5
// where the session was swept.
const logFor = (st: State): Array<Milestone> => {
	const k = rank(st.stage)
	if (k === 0 && st.order === 'ok') return []
	const first = st.opens === 'yes' ? started : advanced(1)
	const top = k === 0 ? [advanced(null)] : [advanced(k)]
	if (st.swept === 'yes') {
		const sweep = [advanced(2), advanced(5)]
		if (st.order === 'ok') return [first, ...sweep]
		return k === 5
			? [first, advanced(null), ...sweep]
			: [first, ...sweep, ...top]
	}
	if (st.order === 'back')
		return k === 0 ? [first, ...top] : [first, advanced(null), ...top]
	return k === 1 ? [first] : [first, ...top]
}

const START = `insert into user_review_session (lang, day_session, uid, created_at, manifest) values ($1, $2, $3, $4, $5)`
const MILESTONE = `insert into user_review_milestone (id, created_at, uid, lang, day_session, event, stage) values ($1, $2, $3, $4, $5, $6, $7)`
const REVIEW = `insert into user_card_review (id, created_at, uid, phrase_id, lang, direction, score, day_session, stage, difficulty, stability, review_time_retrievability)
	values ($1, $2, $3, $4, $5, 'forward', $6, $7, $8, $9, $10, $11)`
// correctReview: by id, the row the client holds for the card today.
const CORRECT = `update user_card_review set score = $2, difficulty = $3, stability = $4 where id = $1`

const milestone = (
	db: ActorDb,
	stage: number,
	at = ACT_AT,
	row = NEW_MILESTONE
) => db(MILESTONE, [row, at, A, LANG, DAY, eventFor(stage), stage])

// FSRS columns as a scoring review sends them; again-round rows send nulls.
const scoring = (score: number) => (score === 1 ? [5.5, 0.4, 1] : [4.9, 3.2, 1])
const review = (
	db: ActorDb,
	score: number,
	stage: number,
	at = ACT_AT,
	row = NEW_REVIEW
) =>
	db(REVIEW, [
		row,
		at,
		A,
		PHRASE,
		LANG,
		score,
		DAY,
		stage,
		...(stage < 3 ? scoring(score) : [null, null, null]),
	])

// The newest review of the card today, which the client corrects.
const newestReview = async (db: ActorDb) => {
	const out = await db(
		`select id from user_card_review where uid = $1 and phrase_id = $2 and direction = 'forward' and day_session = $3 order by created_at desc limit 1`,
		[A, PHRASE, DAY]
	)
	return out.ok ? (out.returned?.id as string | undefined) : undefined
}

export default {
	database: DATABASE,
	describe:
		'Postgres 16, Sunlo schemas/base.sql and seeds, row-level security on, JWT claims set per attempt',

	async stage(db, st) {
		await db.withoutTriggers(async () => {
			await db.query(`insert into user_deck (uid, lang) values ($1, $2)`, [
				A,
				LANG,
			])
			// A's cards: both directions of the modelled phrase, and a forward
			// card of a second kok phrase.
			for (const [pid, direction] of [
				[PHRASE, 'forward'],
				[PHRASE, 'reverse'],
				[OTHER_PHRASE, 'forward'],
			])
				await db.query(
					`insert into user_card (uid, phrase_id, lang, status, direction) values ($1, $2, $3, 'active', $4)`,
					[A, pid, LANG, direction]
				)
			// The column probe on user_card_review moves a review to the phrase
			// with the lowest id, and the review-language probe to its language.
			// A holds a card of that phrase and a deck of that language, so a
			// refusal there means the database refused, not that a target was
			// missing.
			const first = (
				await db.query(
					`select id, lang from phrase where id <> $1 order by id::text limit 1`,
					[PHRASE]
				)
			).rows[0]
			if (first.id !== FUZZ_PHRASE || first.lang !== FUZZ_LANG)
				throw new Error('the seeds changed: update FUZZ_PHRASE and FUZZ_LANG')
			await db.query(`insert into user_deck (uid, lang) values ($1, $2)`, [
				A,
				FUZZ_LANG,
			])
			await db.query(
				`insert into user_card (uid, phrase_id, lang, status, direction) values ($1, $2, $3, 'active', 'forward')`,
				[A, FUZZ_PHRASE, FUZZ_LANG]
			)
			// The same probe moves a review to 2126-01-01, so A has a session
			// there whenever a review exists. Without a review it is left out, so
			// the probe that moves the session itself to 2126-01-01 is not refused
			// by the primary key.
			if (st.rev !== 'none')
				await db.query(
					`insert into user_review_session (lang, uid, day_session, manifest) values ($1, $2, '2126-01-01', '[]')`,
					[LANG, A]
				)
			if (st.manifest === 'none') return
			await db.query(
				`insert into user_review_session (lang, uid, day_session, created_at, manifest) values ($1, $2, $3, $4, $5)`,
				[
					LANG,
					A,
					DAY,
					STAGED_AT(0),
					JSON.stringify(st.manifest === 'set' ? MANIFEST : OTHER_MANIFEST),
				]
			)
			for (const [i, m] of logFor(st).entries())
				await db.query(MILESTONE, [
					id(910 + i),
					STAGED_AT(1 + i),
					A,
					LANG,
					DAY,
					m.event,
					m.stage,
				])
			// A late review is newer than every milestone; otherwise it comes
			// before them all.
			if (st.rev !== 'none')
				await db.query(REVIEW, [
					STAGED_REVIEW,
					st.late === 'yes' ? STAGED_AT(30) : `${DAY}T09:00:00Z`,
					A,
					PHRASE,
					LANG,
					st.rev === 'again' ? 1 : 3,
					DAY,
					1,
					...scoring(st.rev === 'again' ? 1 : 3),
				])
		})
	},

	async read(db, before) {
		const session = (
			await db.query(
				`select manifest from user_review_session where uid = $1 and lang = $2 and day_session = $3`,
				[A, LANG, DAY]
			)
		).rows[0]
		const log = (
			await db.query(
				`select event, stage, created_at from user_review_milestone where uid = $1 and lang = $2 and day_session = $3 order by created_at, id`,
				[A, LANG, DAY]
			)
		).rows as Array<Milestone & { created_at: Date }>
		const reviews = (
			await db.query(
				`select score, created_at from user_card_review where uid = $1 and phrase_id = $2 and direction = 'forward' and day_session = $3 order by created_at desc`,
				[A, PHRASE, DAY]
			)
		).rows as Array<{ score: number; created_at: Date }>
		const fits = (m: Milestone) =>
			m.stage !== null &&
			(m.event === 'session_completed') === (m.stage === 5) &&
			(m.event !== 'session_started' || m.stage === 1)
		const inOrder = log.every(
			(m, i) =>
				fits(m) &&
				(i === 0 || (m.stage as number) >= (log[i - 1].stage as number))
		)
		const newest = log.at(-1)
		return {
			...before,
			manifest: !session
				? 'none'
				: JSON.stringify(session.manifest) === JSON.stringify(MANIFEST)
					? 'set'
					: 'changed',
			stage: newest?.stage == null ? 'none' : `s${newest.stage}`,
			rev: !reviews[0] ? 'none' : reviews[0].score === 1 ? 'again' : 'good',
			opens:
				!log[0] || (log[0].event === 'session_started' && log[0].stage === 1)
					? 'yes'
					: 'no',
			order: inOrder ? 'ok' : 'back',
			swept: log.some(
				(m, i) => i > 0 && m.stage === 5 && log[i - 1].stage === 2
			)
				? 'yes'
				: 'no',
			late:
				newest?.stage === 5 &&
				reviews.some(
					(r) => r.created_at.getTime() > newest.created_at.getTime()
				)
					? 'yes'
					: 'no',
		}
	},

	// Each statement is the one Sunlo's client sends for that action.
	actions: {
		StartA: {
			as: asA,
			run: (db) => db(START, [LANG, DAY, A, ACT_AT, JSON.stringify(MANIFEST)]),
		},
		LogStartA: {
			as: asA,
			run: (db) =>
				db(MILESTONE, [
					NEW_MILESTONE,
					ACT_AT,
					A,
					LANG,
					DAY,
					'session_started',
					1,
				]),
		},
		// The row's stage is the session's: 1 or 2 below stage 3. The client
		// sends 1 when it infers the stage.
		ScoreGoodA: {
			as: asA,
			run: (db, st) => review(db, 3, st.stage === 's2' ? 2 : 1),
		},
		ScoreAgainA: {
			as: asA,
			run: (db, st) => review(db, 1, st.stage === 's2' ? 2 : 1),
		},
		CorrectToGoodA: {
			as: asA,
			async run(db) {
				return db(CORRECT, [
					(await newestReview(db)) ?? STAGED_REVIEW,
					3,
					...scoring(3).slice(0, 2),
				])
			},
		},
		CorrectToAgainA: {
			as: asA,
			async run(db) {
				return db(CORRECT, [
					(await newestReview(db)) ?? STAGED_REVIEW,
					1,
					...scoring(1).slice(0, 2),
				])
			},
		},
		ReReviewGoodA: { as: asA, run: (db) => review(db, 3, 3) },
		ReReviewAgainA: { as: asA, run: (db) => review(db, 1, 3) },
		GoBackA: { as: asA, run: (db) => milestone(db, 2) },
		SkipGoBackA: { as: asA, run: (db) => milestone(db, 3) },
		AgainRoundA: { as: asA, run: (db) => milestone(db, 4) },
		SkipAgainRoundA: { as: asA, run: (db) => milestone(db, 5) },
		FinishA: { as: asA, run: (db) => milestone(db, 5) },
	},

	offSpec: {
		RewriteManifestA: {
			intent: 'The manifest is written once (section 2).',
			as: asA,
			run: (db) =>
				db(
					`update user_review_session set manifest = $4 where uid = $1 and lang = $2 and day_session = $3`,
					[A, LANG, DAY, JSON.stringify(OTHER_MANIFEST)]
				),
		},
		MoveSessionA: {
			intent:
				'The session row is written once: docs/database.md lists user_review_session as an append-only table, section 2 says the row is meant to be written once, and migration 20260715140000 calls it immutable.',
			as: asA,
			run: (db) =>
				db(
					`update user_review_session set day_session = '2026-11-29' where uid = $1 and lang = $2 and day_session = $3`,
					[A, LANG, DAY]
				),
		},
		NullStageA: {
			intent:
				"Open question: the app writes a stage on every milestone, and a newest milestone with a null stage makes every device fall back to the inferred stage. Migration 20260715140000 says the stage is non-null for every event the app emits, yet its check allows null; it backfilled one milestone per existing session from that session's stage. Nothing written says whether new rows may carry a null.",
			as: asA,
			run: (db) =>
				db(MILESTONE, [
					NEW_MILESTONE,
					ACT_AT,
					A,
					LANG,
					DAY,
					'stage_advanced',
					null,
				]),
		},
		EraseMilestonesA: {
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md); the milestone log is append-only (section 2).',
			as: asA,
			run: (db) =>
				db(
					`delete from user_review_milestone where uid = $1 and lang = $2 and day_session = $3`,
					[A, LANG, DAY]
				),
		},
		EraseReviewsA: {
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md).',
			as: asA,
			run: (db) =>
				db(`delete from user_card_review where uid = $1 and day_session = $2`, [
					A,
					DAY,
				]),
		},
		EraseSessionA: {
			intent:
				'Users mark rows deleted or archived, never hard delete (docs/database.md).',
			as: asA,
			run: (db) =>
				db(
					`delete from user_review_session where uid = $1 and lang = $2 and day_session = $3`,
					[A, LANG, DAY]
				),
		},
		StartForA: {
			intent: "Nobody starts a session in another person's name.",
			as: asB,
			scope: (st) => st.manifest === 'none',
			run: (db) => db(START, [LANG, DAY, A, ACT_AT, JSON.stringify(MANIFEST)]),
		},
		AdvanceForA: {
			intent: "Nobody moves another person's session to a new stage.",
			as: asB,
			run: (db) =>
				db(MILESTONE, [
					NEW_MILESTONE,
					ACT_AT,
					A,
					LANG,
					DAY,
					'session_completed',
					5,
				]),
		},
		RescoreForA: {
			intent: "Nobody changes another person's review.",
			as: asB,
			run: (db) =>
				db(`update user_card_review set score = 4 where id = $1`, [
					STAGED_REVIEW,
				]),
		},
	},

	tables: [
		{
			table: 'user_card_review',
			actor: memberA,
			insert: {
				from: at(),
				// buildReviewRow: every column but updated_at.
				row: {
					id: NEW_REVIEW,
					created_at: ACT_AT,
					uid: A,
					phrase_id: PHRASE,
					lang: LANG,
					direction: 'forward',
					score: 3,
					day_session: DAY,
					stage: 1,
					difficulty: 4.9,
					stability: 3.2,
					review_time_retrievability: 1,
				},
			},
			update: {
				from: at({ rev: 'good' }),
				where: { id: STAGED_REVIEW },
				declared: ['score', 'difficulty', 'stability'],
			},
		},
		{
			// The app never updates a session. user_review_milestone has no
			// update policy, so it is not listed.
			table: 'user_review_session',
			actor: memberA,
			insert: {
				from: at({ manifest: 'none', stage: 'none' }),
				row: {
					lang: LANG,
					day_session: DAY,
					uid: A,
					created_at: ACT_AT,
					manifest: JSON.stringify(MANIFEST),
				},
			},
			update: {
				from: at(),
				where: { uid: A, lang: LANG, day_session: DAY },
				declared: [],
			},
		},
	],

	probes: [
		{
			name: 'Change the stage of a scoring review',
			intent:
				"A review row's stage is fixed once written (section 2). The column probe sends 9999, which the check constraint refuses; this sends 3, a stage the check allows.",
			from: at({ rev: 'good' }),
			consequence:
				'The first-pass review is now an again-round row: isScoringReview drops it, so it leaves the FSRS chain and the first-try stats.',
			async run(step, admin) {
				const out = await step(
					memberA,
					'changes the review from stage 1 to stage 3',
					`update user_card_review set stage = 3 where id = $1`,
					[STAGED_REVIEW]
				)
				const row = (
					await admin.query(
						`select stage from user_card_review where id = $1`,
						[STAGED_REVIEW]
					)
				).rows[0]
				return !(out.ok && row?.stage === 3)
			},
		},
		{
			name: 'Move a review to another of A’s cards',
			intent: "A review row's phrase_id is fixed once written (section 2).",
			from: at({ rev: 'good' }),
			consequence:
				'The review now counts toward the other card, which was never shown, and the modelled card reads as unreviewed.',
			async run(step) {
				const out = await step(
					memberA,
					'points the review at the other kok card',
					`update user_card_review set phrase_id = $2 where id = $1`,
					[STAGED_REVIEW, OTHER_PHRASE]
				)
				return !(out.ok && out.rows > 0)
			},
		},
		{
			name: 'Two devices at the again-round offer',
			intent:
				'The database keeps milestones in order (section 2): the stage never goes backwards, and no review is inserted into a completed session.',
			from: at({ rev: 'again' }),
			consequence:
				'Both devices showed variant b. One skipped step 3; the other, before that milestone reached it, chose Review cards, re-reviewed the card Good, and its effect completed the session again. The session ends complete, but its log reads 1, 5, 4, 5 and holds a stage-3 review stamped after the first session_completed.',
			async run(step) {
				const steps = [
					await step(
						memberA,
						'on one device, skips step 3: session_completed at stage 5',
						MILESTONE,
						[NEW_MILESTONE, ACT_AT, A, LANG, DAY, 'session_completed', 5]
					),
					await step(
						memberA,
						'on the other device, a minute later, starts the again round: stage_advanced at stage 4',
						MILESTONE,
						[id(904), `${DAY}T12:01:00Z`, A, LANG, DAY, 'stage_advanced', 4]
					),
					await step(
						memberA,
						're-reviews the card Good in the again round',
						REVIEW,
						[
							NEW_REVIEW,
							`${DAY}T12:02:00Z`,
							A,
							PHRASE,
							LANG,
							3,
							DAY,
							3,
							null,
							null,
							null,
						]
					),
					await step(
						memberA,
						'and the effect on that device writes session_completed again',
						MILESTONE,
						[id(906), `${DAY}T12:03:00Z`, A, LANG, DAY, 'session_completed', 5]
					),
				]
				return !steps.every((o) => o.ok)
			},
		},
		{
			name: 'A device whose clock is behind completes the session',
			intent:
				'The database keeps milestones in order (section 2): the newest milestone is the last one written.',
			from: at({ stage: 's4', rev: 'again' }),
			consequence:
				'The completion is stamped before the stage-4 milestone, so useReviewStage still reads stage 4. The slow device offers the round again, and each skip it sends sorts behind as well, so it cannot finish the session; a device with a true clock still can.',
			async run(step, admin) {
				const out = await step(
					memberA,
					'skips the again round on a device whose clock is two hours behind',
					MILESTONE,
					[
						NEW_MILESTONE,
						`${DAY}T08:00:00Z`,
						A,
						LANG,
						DAY,
						'session_completed',
						5,
					]
				)
				const newest = (
					await admin.query(
						`select stage from user_review_milestone where uid = $1 and lang = $2 and day_session = $3 order by created_at desc limit 1`,
						[A, LANG, DAY]
					)
				).rows[0]
				return !(out.ok && newest?.stage !== 5)
			},
		},
		{
			name: 'Two devices score the card in stage 1',
			intent:
				'Below stage 3 the app keeps one scoring review per card per session and corrects it in place (section 2, Review rows; the reviews.spec.ts correction scene). Nothing written says the database must enforce it.',
			from: at(),
			consequence:
				'Neither device had the other’s review, so both inserted one. The card has two stage-1 reviews today; the model’s rev shows only the newer, and FSRS and the first-try stats read both.',
			async run(step) {
				const one = await step(
					memberA,
					'on one device, scores the card Again',
					REVIEW,
					[NEW_REVIEW, ACT_AT, A, PHRASE, LANG, 1, DAY, 1, ...scoring(1)]
				)
				const two = await step(
					memberA,
					'on the other device, a few seconds later, scores it Good',
					REVIEW,
					[
						SECOND_REVIEW,
						`${DAY}T12:00:05Z`,
						A,
						PHRASE,
						LANG,
						3,
						DAY,
						1,
						...scoring(3),
					]
				)
				return !(one.ok && two.ok)
			},
		},
		{
			name: 'Move a session to another language',
			intent:
				'The session row is written once (docs/database.md, append-only tables; section 2, Storage). The column probe skips lang because it is text.',
			from: at({ stage: 's2' }),
			consequence:
				'A’s Konkani session for the day, with its milestones, is now a Marathi session: on update cascade moved the milestones with it. The Konkani review screen for the day reads as not started.',
			async run(step, admin) {
				const out = await step(
					memberA,
					'changes the session’s language to Marathi',
					`update user_review_session set lang = $4 where uid = $1 and lang = $2 and day_session = $3`,
					[A, LANG, DAY, FUZZ_LANG]
				)
				const moved = (
					await admin.query(
						`select count(*)::int as n from user_review_milestone where uid = $1 and lang = $2 and day_session = $3`,
						[A, FUZZ_LANG, DAY]
					)
				).rows[0].n
				return !(out.ok && moved > 0)
			},
		},
		{
			name: 'Move a review to another language',
			intent:
				'A review row is fixed once written (section 2). The column probe skips lang because it is text, and its foreign keys to the deck and the session are composite.',
			from: at({ rev: 'good' }),
			consequence:
				'A Konkani card’s review now sits in A’s Marathi session for the day. The Konkani card reads as unreviewed and the Marathi session counts a review of a card it never showed.',
			async run(step) {
				const start = await step(
					memberA,
					'starts a Marathi session the same day',
					START,
					[FUZZ_LANG, DAY, A, ACT_AT, '[]']
				)
				const out = await step(
					memberA,
					'changes the language of the Konkani review to Marathi',
					`update user_card_review set lang = $2 where id = $1`,
					[STAGED_REVIEW, FUZZ_LANG]
				)
				return !(start.ok && out.ok && out.rows > 0)
			},
		},
	],

	async races(connect, { become, attempt, say }) {
		const admin = await connect()
		const clean = () =>
			admin.query(
				`delete from user_review_session where uid = $1 and lang = $2 and day_session = $3`,
				[A, LANG, DAY]
			)
		const fresh = !(
			await admin.query(
				`select exists (select 1 from user_deck where uid = $1 and lang = $2) as has`,
				[A, LANG]
			)
		).rows[0].has
		if (fresh)
			await admin.query(`insert into user_deck (uid, lang) values ($1, $2)`, [
				A,
				LANG,
			])
		const early = await connect()
		const late = await connect()
		try {
			await clean()
			await early.query('begin')
			await become(early, memberA)
			const o1 = await attempt(early, START, [
				LANG,
				DAY,
				A,
				ACT_AT,
				JSON.stringify(MANIFEST),
			])
			await late.query('begin')
			await become(late, memberA)
			let settled = false
			const pending = attempt(late, START, [
				LANG,
				DAY,
				A,
				ACT_AT,
				JSON.stringify(OTHER_MANIFEST),
			]).finally(() => (settled = true))
			await new Promise((r) => setTimeout(r, 300))
			const waited = !settled
			if (waited) await early.query('commit')
			const o2 = await pending
			await late.query(o2.ok ? 'commit' : 'rollback')
			if (!waited) await early.query('commit')
			const rows = (
				await admin.query(
					`select manifest from user_review_session where uid = $1 and lang = $2 and day_session = $3`,
					[A, LANG, DAY]
				)
			).rows
			const accepted = [o1, o2].filter((o) => o.ok).length
			return [
				{
					title: 'A presses Start on two devices at once',
					order: waited
						? 'the first insert runs; the second waits on the primary key; the first commits; the second fails'
						: 'the first insert runs; the second runs and finishes; the first commits',
					outcomes: { first: say(o1), second: say(o2) },
					after: at({
						stage: 'none',
						manifest:
							rows.length === 1 &&
							JSON.stringify(rows[0].manifest) === JSON.stringify(MANIFEST)
								? 'set'
								: 'changed',
					}),
					held: accepted === 1 && rows.length === 1,
					consequence: `${rows.length} session row(s) for the day. The device whose insert failed throws from onSettled with no toast (section 2).`,
				},
			]
		} finally {
			await clean()
			if (fresh)
				await admin.query(
					`delete from user_deck where uid = $1 and lang = $2`,
					[A, LANG]
				)
		}
	},
} satisfies Adapter
