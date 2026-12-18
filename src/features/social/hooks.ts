import { useEffect, useState } from 'react'
import { toastError, toastNeutral, toastSuccess } from '@/components/ui/sonner'

import type { Tables } from '@/types/supabase'
import type { UseLiveQueryResult, uuid } from '@/types/main'
import {
	ChatMessageSchema,
	FriendRequestActionSchema,
	type ChatMessageRelType,
	type ChatMessageType,
	type FriendRequestResponseType,
} from './schemas'
import {
	applyRealtimeRow,
	writeRealtimeRow,
} from '@/lib/collections/synced-row'
import supabase from '@/lib/supabase-client'
import { useUserId } from '@/lib/use-auth'
import { and, eq, isNull, useLiveQuery } from '@tanstack/react-db'
import {
	chatMessagesCollection,
	friendRequestActionsCollection,
	sendFriendRequestAction,
} from './collections'
import { mapArrays } from '@/lib/utils'
import { friendSummaries, relationsFull, type RelationsFullType } from './live'
import {
	ANSWER_OF,
	friendState,
	offeredActions,
	type FriendState,
} from './friendship'

export const useRelationFriends = (): UseLiveQueryResult<
	RelationsFullType[]
> => {
	return useLiveQuery((q) =>
		q
			.from({ relation: relationsFull })
			.where(({ relation }) => eq(relation.status, 'friends'))
	)
}

export const useIncomingFriendRequests = (): UseLiveQueryResult<
	RelationsFullType[]
> => {
	return useLiveQuery((q) =>
		q
			.from({ relation: relationsFull })
			.where(({ relation }) =>
				and(
					eq(relation.status, 'pending'),
					eq(relation.most_recent_uid_by, relation.uid)
				)
			)
	)
}

export const useOneRelation = (
	uid: uuid
): UseLiveQueryResult<RelationsFullType> =>
	useLiveQuery({
		query: (q) =>
			q
				.from({ relation: relationsFull })
				.where(({ relation }) => eq(relation.uid, uid))
				.findOne(),
	})

/** What each action tells the person who took it, once the server stores it. */
export const FRIEND_ACTION_TOAST: Record<
	FriendRequestResponseType,
	{ text: string; tone: 'success' | 'neutral' }
> = {
	invite: { text: 'Friend request sent 👍', tone: 'success' },
	accept: {
		text: 'Accepted invitation. You are now connected 👍',
		tone: 'success',
	},
	decline: { text: 'Declined this invitation', tone: 'neutral' },
	cancel: { text: 'Cancelled this invitation', tone: 'neutral' },
	remove: { text: 'You are no longer friends', tone: 'neutral' },
}

/** What `useFriendRequestAction` hands back to a button. */
export type FriendRequestAction = {
	act: (action_type: FriendRequestResponseType) => void
	/** The relationship as it stands, which decides the actions to offer. */
	state: FriendState
	/** An action this hook took is still on its way to the server. */
	isPending: boolean
	/** The last action this hook took, for a call site showing an outcome. */
	lastAction: FriendRequestResponseType | null
	error: Error | null
}

type ActionState = Omit<FriendRequestAction, 'act' | 'state'> & {
	uid_for: uuid
}

/** Nothing has been tried yet for this person. */
const NO_ACTION_YET = {
	isPending: false,
	lastAction: null,
	error: null,
} satisfies Omit<ActionState, 'uid_for'>

/** A millisecond after `iso`, or now if that is later. */
const stampAfter = (iso: string | undefined): string =>
	new Date(Math.max(Date.now(), iso ? Date.parse(iso) + 1 : 0)).toISOString()

/**
 * Pairs with an action on its way to the server. While one is in flight the
 * pair takes no other, so a quick second click cannot act on a state the
 * server has not stored yet.
 */
const pairsInFlight = new Set<string>()

/**
 * Record one friend request action. It shows at once, and the pair takes no
 * other action until the server stores this one (`isPending`).
 */
export const useFriendRequestAction = (uid_for: uuid): FriendRequestAction => {
	const uid_by = useUserId()
	// Scoped to `uid_for` so navigating from one profile to another does not
	// show the previous person's outcome — this component stays mounted.
	const [state, setState] = useState<ActionState>({
		uid_for,
		...NO_ACTION_YET,
	})
	const current: ActionState =
		state.uid_for === uid_for ? state : { uid_for, ...NO_ACTION_YET }
	const { data: summary, isReady } = useLiveQuery({
		query: (q) =>
			q
				.from({ summary: friendSummaries })
				.where(({ summary }) => eq(summary.uid, uid_for))
				.findOne(),
	})
	const friendship = friendState({ isReady, summary }, uid_for)

	const act = (action_type: FriendRequestResponseType) => {
		if (!uid_by) return
		if (!offeredActions(friendship).includes(action_type)) {
			toastNeutral('This friendship just changed. Check it and try again.')
			return
		}
		const [uid_less, uid_more] = [uid_by, uid_for].toSorted()
		const pairKey = `${uid_less}--${uid_more}`
		if (pairsInFlight.has(pairKey)) return
		pairsInFlight.add(pairKey)
		setState({ uid_for, isPending: true, lastAction: action_type, error: null })
		const tx = sendFriendRequestAction({
			id: crypto.randomUUID(),
			// Must sort after every action this client holds for the pair, or
			// the fold reads an older action as the newest until the server's
			// row arrives. A clock that runs behind would do that.
			created_at: stampAfter(summary?.most_recent_created_at),
			uid_less,
			uid_more,
			uid_by,
			uid_for,
			action_type,
		})
		const release = () => pairsInFlight.delete(pairKey)
		tx.when('settled').then(release, release)
		tx.when('settled').then(
			() => {
				setState((prev) =>
					prev.uid_for === uid_for && prev.lastAction === action_type
						? { ...prev, isPending: false }
						: prev
				)
				// A "yes" makes friends only if the other person's "yes" still
				// counts; if they withdrew it meanwhile, this one asks them instead.
				const status = friendSummaries.get(pairKey)?.status
				const outcome =
					ANSWER_OF[action_type] === 'no'
						? action_type
						: status === 'friends'
							? 'accept'
							: 'invite'
				const toast = FRIEND_ACTION_TOAST[outcome]
				if (toast.tone === 'success') toastSuccess(toast.text)
				else toastNeutral(toast.text)
			},
			(caught: unknown) => {
				const failure =
					caught instanceof Error ? caught : new Error(String(caught))
				console.log(
					`Something went wrong trying to modify your relationship:`,
					failure,
					action_type
				)
				setState({
					uid_for,
					isPending: false,
					lastAction: null,
					error: failure,
				})
				toastError(`Something went wrong with this interaction`)
			}
		)
	}

	return {
		act,
		state: friendship,
		isPending: current.isPending,
		lastAction: current.lastAction,
		error: current.error,
	}
}

type ChatsMap = {
	[key: uuid]: Array<ChatMessageRelType & { friendUid: uuid; isByMe: boolean }>
}

export const useAllChats = (): UseLiveQueryResult<ChatsMap> => {
	const userId = useUserId()
	const initialQuery = useLiveQuery({
		queryKey: ['all-chats', userId],
		query: (q) =>
			q
				.from({ message: chatMessagesCollection })
				.orderBy(({ message }) => message.created_at, 'asc')
				.fn.select(({ message }) => ({
					...message,
					friendUid:
						message.sender_uid === userId
							? message.recipient_uid
							: message.sender_uid,
					isByMe: message.sender_uid === userId,
				})),
	})

	return {
		...initialQuery,
		data: !initialQuery.data
			? undefined
			: mapArrays<ChatMessageRelType, 'friendUid'>(
					initialQuery.data,
					'friendUid'
				),
	}
}

export const useOneFriendChat = (
	uid: uuid
): UseLiveQueryResult<ChatMessageRelType[]> => {
	const userId = useUserId()

	const result = useLiveQuery({
		queryKey: ['one-friend-chat', uid, userId],
		query: (q) =>
			q
				.from({ message: chatMessagesCollection })
				// Use .fn.where() for custom JS filter since or(eq(), eq()) wasn't matching correctly
				.fn.where(({ message }) => {
					return message.sender_uid === uid || message.recipient_uid === uid
				})
				.orderBy(({ message }) => message.created_at, 'asc')
				.fn.select(({ message }) => ({
					...message,
					friendUid:
						message.sender_uid === userId
							? message.recipient_uid
							: message.sender_uid,
					isByMe: message.sender_uid === userId,
				})),
	})
	return result
}

// Hook to get unread messages (messages sent to the current user that haven't been read)
export const useUnreadMessages = (): UseLiveQueryResult<ChatMessageType[]> => {
	const userId = useUserId()
	return useLiveQuery({
		query: (q) =>
			q
				.from({ message: chatMessagesCollection })
				.where(({ message }) =>
					and(eq(message.recipient_uid, userId), isNull(message.read_at))
				),
	})
}

/** One canonical list for the chats sidebar: unique by uid, sorted unread-first. */
export type ChatEntry = {
	uid: uuid
	profile: RelationsFullType['profile']
	status: 'friends' | 'pending'
	unreadCount: number
	hasPendingRequest: boolean
	oldestUnread: ChatMessageType | null
	mostRecentMessage: ChatMessageRelType | null
	mostRecentActivity: string
}

export const useChatEntries = (): {
	data: Array<ChatEntry> | undefined
	isLoading: boolean
} => {
	const { data: friends, isLoading: isLoadingFriends } = useRelationFriends()
	const { data: incomingRequests, isLoading: isLoadingRequests } =
		useIncomingFriendRequests()
	const { data: chats, isLoading: isLoadingChats } = useAllChats()
	const { data: unreadMessages } = useUnreadMessages()

	const isLoading =
		!!isLoadingFriends || !!isLoadingRequests || !!isLoadingChats

	if (!friends && !incomingRequests) return { data: undefined, isLoading }

	// Build unread-message maps keyed by sender uid
	const unreadCountByUid = new Map<string, number>()
	const oldestUnreadByUid = new Map<string, ChatMessageType>()
	unreadMessages?.forEach((msg) => {
		unreadCountByUid.set(
			msg.sender_uid,
			(unreadCountByUid.get(msg.sender_uid) ?? 0) + 1
		)
		const existing = oldestUnreadByUid.get(msg.sender_uid)
		if (!existing || msg.created_at < existing.created_at)
			oldestUnreadByUid.set(msg.sender_uid, msg)
	})

	// Collect uids we've already added
	const seen = new Set<string>()
	const entries: Array<ChatEntry> = []

	// Incoming requests first (they may also be in friends if status just changed)
	incomingRequests?.forEach((req) => {
		seen.add(req.uid)
		entries.push({
			uid: req.uid,
			profile: req.profile,
			status: 'pending',
			unreadCount: unreadCountByUid.get(req.uid) ?? 0,
			hasPendingRequest: true,
			oldestUnread: oldestUnreadByUid.get(req.uid) ?? null,
			mostRecentMessage: chats?.[req.uid]?.at(-1) ?? null,
			mostRecentActivity: req.most_recent_created_at,
		})
	})

	// Then friends (skip any already added as pending)
	friends?.forEach((friend) => {
		if (seen.has(friend.uid)) return
		seen.add(friend.uid)
		const lastMsg = chats?.[friend.uid]?.at(-1) ?? null
		entries.push({
			uid: friend.uid,
			profile: friend.profile,
			status: 'friends',
			unreadCount: unreadCountByUid.get(friend.uid) ?? 0,
			hasPendingRequest: false,
			oldestUnread: oldestUnreadByUid.get(friend.uid) ?? null,
			mostRecentMessage: lastMsg,
			mostRecentActivity: lastMsg?.created_at ?? friend.most_recent_created_at,
		})
	})

	// Sort: unread/pending first, then by most recent activity
	entries.sort((a, b) => {
		const aHot = a.unreadCount > 0 || a.hasPendingRequest
		const bHot = b.unreadCount > 0 || b.hasPendingRequest
		if (aHot && !bHot) return -1
		if (bHot && !aHot) return 1
		return a.mostRecentActivity < b.mostRecentActivity ? 1 : -1
	})

	return { data: entries, isLoading }
}

// Badge count: unique people with any unread activity
export const useUnreadChatsCount = (): number | undefined => {
	const { data: entries } = useChatEntries()
	if (!entries) return undefined
	const count = entries.filter(
		(e) => e.unreadCount > 0 || e.hasPendingRequest
	).length
	return count || undefined
}

/**
 * Mark every unread message from one friend read. Fire-and-forget: the rows
 * update in this tick, and `chatMessagesCollection.onUpdate` owns the error
 * toast and the rollback.
 */
export const markChatRead = ({
	friendUid,
	recipientUid,
	read_at,
}: {
	friendUid: uuid
	recipientUid: uuid
	read_at: string
}) => {
	const unreadIds = chatMessagesCollection.toArray
		.filter(
			(message) =>
				message.sender_uid === friendUid &&
				message.recipient_uid === recipientUid &&
				message.read_at === null
		)
		.map((message) => message.id)
	if (unreadIds.length === 0) return
	chatMessagesCollection.update(unreadIds, (drafts) => {
		drafts.forEach((draft) => {
			draft.read_at = read_at
		})
	})
}

/** What can be shared into a chat with friends, by message_type + its FK. */
export type ShareableContent =
	| { message_type: 'recommendation'; phrase_id: uuid }
	| { message_type: 'request'; request_id: uuid }
	| { message_type: 'playlist'; playlist_id: uuid }

const SHARE_SUCCESS_TOAST: Record<ShareableContent['message_type'], string> = {
	recommendation: 'Phrase sent to friend',
	request: 'Request sent to friend',
	playlist: 'Playlist sent to friend',
}

/**
 * Build one chat message per recipient and hand them to the collection.
 *
 * Every chat message the app writes goes through here, so the row shape and
 * its null foreign keys are stated once. The write is optimistic: unlike a
 * friend request, nothing server-side rejects or rewrites a message, so a
 * failure is a real failure and rolling it back out of the thread is the
 * right thing to show.
 */
const sendChatMessages = ({
	senderUid,
	recipientUids,
	lang,
	content,
}: {
	senderUid: uuid
	recipientUids: Array<uuid>
	lang: string
	content: ShareableContent
}) => {
	// One stamp for the whole share, so a message sent to eight friends sorts
	// identically in all eight threads. The server's stamp replaces it.
	const created_at = new Date().toISOString()
	return chatMessagesCollection.insert(
		recipientUids.map((recipient_uid) => ({
			// Client-generated so the server's row replaces this one rather than
			// joining it. The collection validates against `ChatMessageSchema`.
			id: crypto.randomUUID(),
			created_at,
			sender_uid: senderUid,
			recipient_uid,
			lang,
			phrase_id: null,
			request_id: null,
			playlist_id: null,
			related_message_id: null,
			read_at: null,
			...content,
		}))
	)
}

/**
 * Send a phrase / request / playlist to friends.
 *
 * The hook supplies the sender and owns the toasts; everything that varies
 * per click is an argument. That way one hook serves both the share dialogs,
 * which carry fixed content to many friends, and the chat recommend dialog,
 * which sends to one friend content it picks at click time.
 */
export const useSendToFriends = () => {
	const userId = useUserId()
	return ({
		recipientUids,
		lang,
		content,
	}: {
		recipientUids: Array<uuid>
		lang: string
		content: ShareableContent
	}) => {
		if (!userId) return
		const tx = sendChatMessages({
			senderUid: userId,
			recipientUids,
			lang,
			content,
		})
		tx.when('settled').then(
			() => toastSuccess(SHARE_SUCCESS_TOAST[content.message_type]),
			(error: unknown) => {
				console.log(`Failed to send to friends:`, error, content)
				toastError('Something went wrong')
			}
		)
	}
}

/** Subscribe to realtime friend-request and chat-message events. */
export const useSocialRealtime = () => {
	const userId = useUserId()

	useEffect(() => {
		if (!userId) return

		const friendRequestChannel = supabase
			.channel('friend-request-action-realtime')
			.on(
				'postgres_changes',
				{
					event: 'INSERT',
					schema: 'public',
					table: 'friend_request_action',
				},
				(payload) => {
					const row = FriendRequestActionSchema.parse(payload.new)
					// Only the other party's actions are news. Your own frame
					// echoes back here too, and `useFriendRequestAction` has
					// already toasted it — telling you twice is what the
					// `learner3 accepts a friend request` scene caught.
					// Their "yes" is news only if it made you friends: one that
					// lands after you withdrew yours leaves them asking instead.
					void applyRealtimeRow(friendRequestActionsCollection, row)
						.then(() => friendSummaries.preload())
						.then(() => {
							const summary = friendSummaries.get(
								`${row.uid_less}--${row.uid_more}`
							)
							if (
								row.uid_for === userId &&
								ANSWER_OF[row.action_type] === 'yes' &&
								summary?.status === 'friends' &&
								summary.most_recent_uid_by === row.uid_by
							)
								toastSuccess('Friend request accepted')
						})
				}
			)
			.subscribe()

		// UPDATE lands a friend's read receipt live. No DELETE binding: chat
		// messages are never deleted, and delete frames are not RLS-scoped —
		// see docs/mutations.md before subscribing to one.
		const chatChannel = supabase
			.channel('user-chats')
			.on(
				'postgres_changes',
				{
					event: 'INSERT',
					schema: 'public',
					table: 'chat_message',
				},
				(payload) => {
					const row = ChatMessageSchema.parse(
						payload.new as Tables<'chat_message'>
					)
					writeRealtimeRow(chatMessagesCollection, row)
				}
			)
			.on(
				'postgres_changes',
				{
					event: 'UPDATE',
					schema: 'public',
					table: 'chat_message',
				},
				(payload) => {
					const row = ChatMessageSchema.parse(
						payload.new as Tables<'chat_message'>
					)
					writeRealtimeRow(chatMessagesCollection, row)
				}
			)
			.subscribe()

		return () => {
			void supabase.removeChannel(friendRequestChannel)
			void supabase.removeChannel(chatChannel)
		}
	}, [userId])
}
