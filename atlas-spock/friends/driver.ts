// Drives friend actions against Postgres for `spock test`: one JSON request
// per line on stdin, one answer per line on stdout. Both people are seeded
// members, and each step runs as that person under RLS.
import { execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'

type Answer = 'No' | 'Yes'
type Person = 'A' | 'B'
type Observed = {
	yes_a: Answer
	yes_b: Answer
	kind_a: 'Member'
	kind_b: 'Member'
}

const database =
	process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:54399/sunlo'
const uids: Record<Person, string> = {
	A: 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8',
	B: '2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8',
}
const [uidLess, uidMore] = [uids.A, uids.B].toSorted()
const pairRows = `uid_less = '${uidLess}' and uid_more = '${uidMore}'`
const otherOf = (who: Person): Person => (who === 'A' ? 'B' : 'A')

const psql = (sql: string) =>
	execFileSync('psql', [database, '-At', '-q', '-v', 'ON_ERROR_STOP=1'], {
		input: sql,
		encoding: 'utf8',
		stdio: ['pipe', 'pipe', 'pipe'],
	}).trim()

function observe(): Observed {
	const [status, lastBy] = psql(
		`select status, most_recent_uid_by from friend_summary where ${pairRows}`
	).split('|')
	const saysYes = (who: Person): Answer =>
		status === 'friends' || (status === 'pending' && lastBy === uids[who])
			? 'Yes'
			: 'No'
	return {
		yes_a: saysYes('A'),
		yes_b: saysYes('B'),
		kind_a: 'Member',
		kind_b: 'Member',
	}
}

// The spec has one yes and one no per person; the table has five action types.
function actionType(who: Person, answer: 'yes' | 'no', before: Observed) {
	const mine = before[who === 'A' ? 'yes_a' : 'yes_b'] === 'Yes'
	const theirs = before[who === 'A' ? 'yes_b' : 'yes_a'] === 'Yes'
	if (answer === 'yes') return theirs ? 'accept' : 'invite'
	if (mine && theirs) return 'remove'
	return theirs ? 'decline' : 'cancel'
}

function sendAs(who: Person, type: string) {
	const claims = JSON.stringify({
		sub: uids[who],
		role: 'authenticated',
		is_anonymous: false,
	})
	psql(`begin;
select set_config('request.jwt.claim.sub', '${uids[who]}', true), set_config('request.jwt.claims', '${claims}', true);
set local role authenticated;
insert into friend_request_action (uid_by, uid_for, uid_less, uid_more, action_type)
	values ('${uids[who]}', '${uids[otherOf(who)]}', '${uidLess}', '${uidMore}', '${type}');
commit;`)
}

const reply = (message: object) =>
	process.stdout.write(JSON.stringify(message) + '\n')

for await (const line of createInterface({ input: process.stdin })) {
	const request = JSON.parse(line) as { op: string; action?: string }
	if (request.op === 'quit') break
	if (request.op === 'reset') {
		psql(`delete from friend_request_action where ${pairRows}`)
		reply({ state: observe() })
		continue
	}
	const step = /^(yes|no)_(a|b)$/.exec(request.action?.split('::').pop() ?? '')
	if (!step) {
		reply({ outcome: 'unsupported', state: observe() })
		continue
	}
	const who = step[2].toUpperCase() as Person
	try {
		sendAs(who, actionType(who, step[1] as 'yes' | 'no', observe()))
		reply({ outcome: 'took', state: observe() })
	} catch {
		reply({ outcome: 'refused', state: observe() })
	}
}
