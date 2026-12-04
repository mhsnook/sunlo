import { createFileRoute, Link } from '@tanstack/react-router'
import * as z from 'zod'
import { ArrowRightLeft } from 'lucide-react'

import type { PublicProfileType } from '@/features/profile/schemas'
import { ShowAndLogError } from '@/components/errors'
import { SuccessCheckmark } from '@/components/success-checkmark'
import { Button, buttonVariants } from '@/components/ui/button'
import Callout from '@/components/ui/callout'
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@/components/ui/card'
import { useUserId } from '@/lib/use-auth'
import languages from '@/lib/languages'
import { useProfile } from '@/features/profile/hooks'
import { Loader } from '@/components/ui/loader'
import { avatarUrlify } from '@/lib/hooks'
import { useOnePublicProfile } from '@/features/social/public-profile'
import {
	useFriendRequestAction,
	type FriendRequestAction,
} from '@/features/social/hooks'

const SearchSchema = z.object({
	uid_by: z.string().uuid(),
	uid_for: z.string().uuid(),
	lang: z.string().length(3),
})

export const Route = createFileRoute('/_user/accept-invite')({
	validateSearch: SearchSchema,
	staticData: {
		titleBar: { title: 'Accept Invite' },
	},
	component: AcceptInvitePage,
})

function AcceptInvitePage() {
	const search = Route.useSearch()
	const { data: friend, isLoading } = useOnePublicProfile(search.uid_by)
	if (!search?.uid_by)
		throw new Error('This URL is missing the uid_by parameter')
	const userId = useUserId()
	const { data: profile } = useProfile()
	if (!userId || userId !== search.uid_for)
		throw new Error(
			'Something went wrong; you are not logged in, or this invite link is for a different user'
		)

	// The action is recorded by *this* user about the inviter, and it carries
	// the sorted pair key the friend-summary fold groups on. Writing the row by
	// hand here got both wrong, so it goes through the shared hook.
	const friendRequest = useFriendRequestAction(search.uid_by)

	return (
		<main className="w-app flex h-screen flex-col justify-center p-2 pb-20">
			{isLoading || friendRequest.state.status === 'unknown' ? (
				<Loader />
			) : (
				<Card>
					<CardHeader>
						<CardTitle>
							Accept invite from <strong>{friend?.username}</strong>?
						</CardTitle>
						<CardDescription>
							You'll be able to see some details about their journey learning{' '}
							{languages[search.lang]}; they won't have any access to your
							private data (unless you invite them to a deck you're working on).
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-4">
						{friendRequest.error ? (
							<ShowAndLogError
								error={friendRequest.error}
								text="Something went wrong"
							/>
						) : friendRequest.lastAction === 'decline' ? (
							<ShowDeclined />
						) : friendRequest.state.status === 'friends' ? (
							<ShowAccepted friend={friend} />
						) : friendRequest.state.status === 'pending' &&
						  friendRequest.state.invitedBy === 'them' ? (
							<AcceptInviteForm
								profile={profile}
								friend={friend}
								friendRequest={friendRequest}
							/>
						) : friendRequest.state.status === 'pending' ? (
							<ShowRequestSent />
						) : (
							<ShowInviteClosed />
						)}
					</CardContent>
				</Card>
			)}
		</main>
	)
}

function AcceptInviteForm({
	profile,
	friend,
	friendRequest,
}: {
	profile: { avatar_path: string | null } | null | undefined
	friend: PublicProfileType | null | undefined
	friendRequest: FriendRequestAction
}) {
	return (
		<>
			{profile ? (
				<div className="relative mx-auto flex h-44 max-w-[400px] flex-row items-center justify-around gap-4">
					<img
						src={avatarUrlify(profile.avatar_path, 128)}
						width=""
						className="mx-auto max-w-32 shrink rounded-xl"
						alt={`Your avatar`}
					/>
					{friend ? (
						<>
							<ArrowRightLeft className="mx-auto opacity-70" />
							<img
								src={avatarUrlify(friend.avatar_path, 128)}
								className="mx-auto max-w-32 shrink rounded-xl"
								alt={`${friend.username}'s avatar`}
							/>
						</>
					) : null}
				</div>
			) : null}
			<div className="flex flex-row justify-center gap-4">
				<Button
					size="lg"
					onClick={() => friendRequest.act('accept')}
					disabled={friendRequest.isPending}
				>
					Accept invitation
				</Button>
				<Button
					size="lg"
					variant="neutral"
					onClick={() => friendRequest.act('decline')}
					disabled={friendRequest.isPending}
				>
					Ignore
				</Button>
			</div>
		</>
	)
}

const ShowAccepted = ({
	friend,
}: {
	friend: PublicProfileType | null | undefined
}) => {
	if (!friend)
		throw new Error(
			`Attempted to render the "success" message` +
				` but the app isn't aware that the friend request has been accepted,` +
				` or that the friend's public profile has even been loaded`
		)
	return (
		<Callout Icon={SuccessCheckmark}>
			<div>
				<h2 className="h3">
					Okay! You're now connected with {friend.username}.
				</h2>
				<p>
					<Link
						to="/friends/$uid"
						from={Route.fullPath}
						params={{ uid: friend.uid }}
						className={buttonVariants({ variant: 'default' })}
					>
						Check out their profile
					</Link>
				</p>
			</div>
		</Callout>
	)
}
const ShowDeclined = () => (
	<Callout variant="ghost">
		<div>
			<h2 className="h4">Invitation ignored</h2>
			<p>We won't show you this invitation again.</p>
		</div>
	</Callout>
)

const ShowInviteClosed = () => (
	<Callout>
		<p>This invitation is no longer open. It may have been cancelled.</p>
		<Link to="/friends" className={buttonVariants({ variant: 'neutral' })}>
			Go to your friends
		</Link>
	</Callout>
)

/** Only you are asking: they withdrew their invitation, or never sent one. */
const ShowRequestSent = () => (
	<Callout>
		<p>
			This invitation is no longer open, so your answer was sent to them as a
			friend request.
		</p>
		<Link to="/friends" className={buttonVariants({ variant: 'neutral' })}>
			Go to your friends
		</Link>
	</Callout>
)
