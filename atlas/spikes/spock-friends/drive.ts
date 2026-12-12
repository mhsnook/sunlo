// A random walk of friend actions by A and B against the throwaway database,
// sent as the app sends them, under row-level security. Writes one NDJSON line
// per step for `spock trace`.
//   node drive.ts [steps] [seed] > run.ndjson

import { execFileSync } from 'node:child_process'

type Who = 'A' | 'B'
type Answer = 'Yes' | 'No'
type Observed = {
	yes_a: Answer
	yes_b: Answer
	kind_a: 'Member'
	kind_b: 'Member'
}

const DATABASE =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'
const UID = {
	A: 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8',
	B: '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8',
}
const other = (who: Who): Who => (who === 'A' ? 'B' : 'A')
const [LESS, MORE] = [UID.A, UID.B].toSorted()
const PAIR = `uid_less = '${LESS}' and uid_more = '${MORE}'`

const steps = Number(process.argv[2] ?? 40)
let seed = Number(process.argv[3] ?? 1)
const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31

// Every value spliced into SQL here comes from UID or a fixed action type.
const psql = (sql: string) =>
	execFileSync('psql', [DATABASE, '-At', '-q', '-v', 'ON_ERROR_STOP=1'], {
		input: sql,
		encoding: 'utf8',
		stdio: ['pipe', 'pipe', 'pipe'],
	}).trim()

// A seeded `new-user` account is a member, so the kinds are not read back.
function observe(): Observed {
	const [status, by] = psql(
		`select status, most_recent_uid_by from friend_summary where ${PAIR}`
	).split('|')
	const asking = (who: Who): Answer =>
		status === 'friends' || (status === 'pending' && by === UID[who])
			? 'Yes'
			: 'No'
	return {
		yes_a: asking('A'),
		yes_b: asking('B'),
		kind_a: 'Member',
		kind_b: 'Member',
	}
}

/** The action a person's button sends, from the answers they see. */
function actionFor(who: Who, answer: 'yes' | 'no', st: Observed) {
	const mine = st[who === 'A' ? 'yes_a' : 'yes_b'] === 'Yes'
	const theirs = st[who === 'A' ? 'yes_b' : 'yes_a'] === 'Yes'
	if (answer === 'yes') return theirs ? 'accept' : 'invite'
	return mine && theirs ? 'remove' : theirs ? 'decline' : 'cancel'
}

psql(`delete from friend_request_action where ${PAIR}`)
let state = observe()
console.log(JSON.stringify({ state }))
let refused = 0
for (let i = 0; i < steps; i++) {
	const who: Who = random() < 0.5 ? 'A' : 'B'
	const answer = random() < 0.5 ? 'yes' : 'no'
	const type = actionFor(who, answer, state)
	const claims = JSON.stringify({
		sub: UID[who],
		role: 'authenticated',
		is_anonymous: false,
	})
	try {
		psql(`begin;
select set_config('request.jwt.claim.sub', '${UID[who]}', true), set_config('request.jwt.claims', '${claims}', true);
set local role authenticated;
insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type)
	values ('${UID[who]}', '${UID[other(who)]}', '${LESS}', '${MORE}', '${type}');
commit;`)
	} catch (e) {
		refused++
		console.error(
			`refused: ${who} ${type}: ${(e as { stderr?: string }).stderr ?? e}`
		)
		continue
	}
	state = observe()
	console.log(
		JSON.stringify({ action: `${answer}_${who.toLowerCase()}`, state })
	)
}
console.error(`${steps - refused} steps logged, ${refused} refused`)
