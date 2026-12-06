import { ThumbsUp, UserCheck, UserMinus, X } from 'lucide-react'

import type { uuid } from '@/types/main'
import { ConfirmDestructiveActionDialog } from '@/components/confirm-destructive-action-dialog'
import { Button } from '@/components/ui/button'
import { useFriendRequestAction } from '@/features/social/hooks'
import { useUserId } from '@/lib/use-auth'
import { IconSizedLoader } from '@/components/ui/loader'

export function RelationshipActions({ uid_for }: { uid_for: uuid }) {
	const userId = useUserId()
	const action = useFriendRequestAction(uid_for)
	const { state } = action
	return !userId ? null : state.status === 'unknown' ? (
		<IconSizedLoader />
	) : state.status === 'unconnected' ? (
		<Button
			data-testid="add-friend-button"
			disabled={action.isPending}
			onClick={() => action.act('invite')}
		>
			Add friend <ThumbsUp />
		</Button>
	) : state.status === 'friends' ? (
		<ConfirmDestructiveActionDialog
			title="Would you like to remove this friendship?"
			description="You won't be able to see each other's decks or progress any more."
		>
			<Button
				data-testid="friends-status-button"
				disabled={action.isPending}
				variant="soft"
				className="hover:bg-destructive/30"
			>
				<UserCheck />
				Friends
			</Button>
			<Button
				data-testid="unfriend-button"
				variant="red"
				onClick={() => action.act('remove')}
			>
				<UserMinus />
				Unfriend
			</Button>
		</ConfirmDestructiveActionDialog>
	) : state.invitedBy === 'them' ? (
		<div className="flex flex-row items-center justify-center gap-2">
			<Button
				data-testid="accept-friend-request-button"
				disabled={action.isPending}
				onClick={() => action.act('accept')}
			>
				Confirm friends <ThumbsUp />
			</Button>
			<ConfirmDestructiveActionDialog
				title="Decline this friend request?"
				description="You can still invite them to be friends later."
			>
				<Button
					data-testid="decline-friend-request-button"
					variant="neutral"
					disabled={action.isPending}
				>
					<X />
				</Button>
				<Button
					data-testid="confirm-decline-friend-request-button"
					variant="red"
					onClick={() => action.act('decline')}
				>
					Confirm
				</Button>
			</ConfirmDestructiveActionDialog>
		</div>
	) : (
		<ConfirmDestructiveActionDialog
			title="Cancel your friend request?"
			description=""
		>
			<Button
				data-testid="requested-status-button"
				disabled={action.isPending}
				variant="soft"
				className="hover:bg-destructive/30"
			>
				<UserCheck /> Requested
			</Button>
			<Button
				data-testid="cancel-friend-request-button"
				variant="red"
				onClick={() => action.act('cancel')}
			>
				Cancel request
			</Button>
		</ConfirmDestructiveActionDialog>
	)
}
