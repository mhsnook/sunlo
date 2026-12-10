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
