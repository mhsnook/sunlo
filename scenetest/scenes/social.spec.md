# learner3 accepts a friend request and then unfriends

The seed leaves learner's invite to learner3 pending. Accepting it, and then
undoing it, walks the pair through all three statuses. Each button state is
folded from the action log on the client — no `friend_summary` fetch — so this
scene is what proves the fold and the write-back agree with the server.

cleanup: supabase.from('friend_request_action').delete().eq('uid_by', '[learner3.key]').eq('uid_for', '[learner.key]')

learner3:

- openTo /friends/[learner.key]
- see friend-profile-page
- see accept-friend-request-button
- click accept-friend-request-button
- seeToast toast-success
- see friends-status-button
- click friends-status-button
- click unfriend-button
- seeToast toast-neutral
- see add-friend-button

# learner3 declines a friend request

Declining answers the seeded invite with a "no", so the pair is unconnected and
learner3 can invite learner again.

cleanup: supabase.from('friend_request_action').delete().eq('uid_by', '[learner3.key]').eq('uid_for', '[learner.key]')

learner3:

- openTo /friends/[learner.key]
- see friend-profile-page
- click decline-friend-request-button
- click confirm-decline-friend-request-button
- seeToast toast-neutral
- see add-friend-button

# friend sends a friend request from search and cancels it

The seed holds no action between friend and learner3. The search result row
shows the same folded state as the profile page, with its own buttons.

cleanup: supabase.from('friend_request_action').delete().eq('uid_by', '[friend.key]').eq('uid_for', '[learner3.key]')

friend:

- openTo /friends/chats?search=true
- see friend-search-overlay
- typeInto friend-search-input '[learner3.username]'
- click friend-search-results [learner3.key] add-friend-button
- seeToast toast-success
- click friend-search-results [learner3.key] requested-status-button
- click cancel-friend-request-button
- seeToast toast-neutral
- see friend-search-results [learner3.key] add-friend-button

# learner2 sends a phrase recommendation to a friend in chat

The thread with friend holds one message, so it leaves the share button free. A
thread taller than its card does not scroll, and its messages cover the button.

cleanup: supabase.from('chat_message').delete().eq('sender_uid', '[learner2.key]').eq('recipient_uid', '[friend.key]').eq('phrase_id', '[team.partial_attach_phrase]')

learner2:

- openTo /friends/chats/[friend.key]
- see chat-messages-container
- click chat-share-trigger
- typeInto chat-recommend-overlay chat-recommend-search-input [team.partial_attach_phrase_search]
- click send-phrase-[team.partial_attach_phrase]
- seeToast toast-success
- notSee chat-recommend-overlay
- see chat-messages-container chat-card-preview [team.partial_attach_phrase]
