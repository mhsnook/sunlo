import type { Actor, Adapter } from 'state-atlas'
import current from '../onboarding/adapter.ts'

const A = 'd4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8'
const memberA: Actor = { name: 'A', sub: A }

// The same database and the same statements as the current design: the
// flag is still a key in flags, since the column does not exist yet.
// Setting the flag back is an action here, so it moves out of the off-spec
// list. A guest re-creating the profile to pick a username is the off-spec
// delete and insert below, so its probe is dropped.
const { ReflagA, ...offSpec } = current.offSpec
const [, erase] = current.probes ?? []

export default {
	...current,
	actions: {
		...current.actions,
		ReflagA: { as: ReflagA.as, run: ReflagA.run },
	},
	offSpec: {
		...offSpec,
		EraseProfileA: {
			...offSpec.EraseProfileA,
			intent:
				'A person reads and updates their own profile row and never deletes it: the delete cascades to other people’s rows.',
		},
		RecreateProfileA: {
			...offSpec.RecreateProfileA,
			intent:
				'A person never inserts a profile row: handle_new_user is the only creator. A guest who deleted the row could otherwise insert it again with a username and a photo, past guard_anonymous_profile.',
		},
	},
	probes: [
		erase,
		{
			name: 'Change when a profile was created',
			intent: 'No update changes id or created_at (answer 13).',
			from: { profile: 'done', kindA: 'member' },
			consequence: 'The profile reads as a year older than the account.',
			async run(step) {
				const out = await step(
					memberA,
					'moves created_at on their profile back a year',
					`update user_profile set created_at = created_at - interval '1 year' where uid = $1`,
					[A]
				)
				return !(out.ok && out.rows > 0)
			},
		},
		{
			name: 'A profile updated in the future',
			intent:
				'updated_at is never later than server time (answer 29, which caps updated_at on most tables).',
			from: { profile: 'needs', kindA: 'member' },
			consequence:
				'The profile reads as changed a day from now, and any later edit on a true clock reads as older than it.',
			async run(step, admin) {
				const out = await step(
					memberA,
					'finishes onboarding with updated_at a day ahead of the server',
					`update user_profile set flags = '{"needs-onboarding": false}', updated_at = now() + interval '1 day' where uid = $1`,
					[A]
				)
				const row = (
					await admin.query(
						`select updated_at > now() as ahead from user_profile where uid = $1`,
						[A]
					)
				).rows[0]
				return !(out.ok && row?.ahead)
			},
		},
	],
} satisfies Adapter
