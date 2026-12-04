import { useRef, type MouseEvent } from 'react'
import { toastError, toastSuccess } from '@/components/ui/sonner'
import { ThumbsUp } from 'lucide-react'

import {
	phrasePlaylistUpvotesCollection,
	togglePlaylistUpvote,
	useMyPlaylistUpvote,
} from '@/features/playlists'
import { Button } from '@/components/ui/button'
import { PhrasePlaylistType } from '@/features/playlists/schemas'
import { useRequireAuth } from '@/hooks/use-require-auth'

export function UpvotePlaylist({ playlist }: { playlist: PhrasePlaylistType }) {
	const requireAuth = useRequireAuth()
	const upvote = useMyPlaylistUpvote(playlist.id)
	const hasUpvoted = upvote?.deleted === false

	const toastedTransaction = useRef<object>(null)

	const handleClick = (e: MouseEvent) => {
		e.stopPropagation()
		requireAuth(() => {
			const tx = togglePlaylistUpvote(playlist.id)
			// Quick clicks share one transaction, so only the first click of a
			// transaction wires its toast.
			if (toastedTransaction.current === tx) return
			toastedTransaction.current = tx
			tx.when('settled').then(
				() => {
					const upvotedNow =
						phrasePlaylistUpvotesCollection.get(playlist.id)?.deleted === false
					if (upvotedNow !== hasUpvoted)
						toastSuccess(upvotedNow ? 'Vote added!' : 'Vote removed')
				},
				(err: unknown) => {
					const message = err instanceof Error ? err.message : 'unknown error'
					toastError(`Failed to update upvote: ${message}`)
				}
			)
		}, 'Please log in to vote on playlists')
	}

	return (
		<div className="text-muted-foreground flex flex-row items-center gap-2 text-sm">
			<Button
				variant={hasUpvoted ? 'soft' : 'ghost'}
				aria-label={hasUpvoted ? 'Remove vote' : 'Vote up this playlist'}
				size="icon"
				data-name="upvote-playlist-button"
				onClick={handleClick}
			>
				<ThumbsUp />
			</Button>
			<span className="font-medium">
				{playlist.upvote_count}{' '}
				<span className="sr-only">
					vote{playlist.upvote_count === 1 ? '' : 's'}
				</span>
			</span>
		</div>
	)
}
