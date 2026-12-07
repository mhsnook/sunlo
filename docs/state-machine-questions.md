# State machines: open questions and findings

This is the companion to `docs/state-machines.md`. It collects, per machine, the questions the state atlas raised that need an answer from the owner, and a short record of what each spec found and how far each finding was checked. The answers are the input to redesigning each machine.

Sources: the pull requests that added the specs (#905, #907, #908, #910, #911, #912), each folder's `meta.json` `note`, and the committed `results.json` in each `atlas/<feature>/` folder. Every run was against a plain Postgres 16 with Sunlo's schema, seeds and row-level security, not a Supabase stack: it has no PostgREST, GoTrue or Realtime.

A question that would change a model's states or guards comes first within its machine. A rule that `docs/state-machines.md` or `docs/database.md` already states is not a question: a row that breaks it is a finding. The "Decide" items of the catalogue are repeated here, so this is the one list to answer.

## Summary

| Machine                                                      | Spec                                                   | Questions | Confirmed | Run only | Read from code |
| ------------------------------------------------------------ | ------------------------------------------------------ | --------- | --------- | -------- | -------------- |
| [1. Friendship](#1-friendship)                               | `atlas/friends`                                        | 2         | 0         | 0        | 0              |
| [2. Review session stage](#2-review-session-stage)           | `atlas/review-session`                                 | 3         | 6         | 5        | 0              |
| [4. Card status](#4-card-status)                             | `atlas/cards`                                          | 2         | 8         | 0        | 1              |
| [5. Deck lifecycle](#5-deck-lifecycle)                       | `atlas/decks`                                          | 3         | 7         | 0        | 1              |
| [6. Phrase draft and archive](#6-phrase-draft-and-archive)   | `atlas/phrases`                                        | 4         | 4         | 0        | 0              |
| [7. Translation archive](#7-translation-archive)             | `atlas/translations`                                   | 1         | 4         | 1        | 0              |
| [8. Soft delete](#8-soft-delete-requests-playlists-comments) | `atlas/requests`, `atlas/playlists`                    | 6         | 5         | 6        | 2              |
| [9. Upvotes, links and tags](#9-upvotes-links-and-tags)      | `atlas/comment-upvotes`, `message-tags`, `phrase-tags` | 3         | 6         | 4        | 2              |
| [10. Read receipts](#10-read-receipts)                       | `atlas/read-receipts`                                  | 0         | 5         | 0        | 1              |
| [13. Onboarding and intros](#13-onboarding-and-intros)       | `atlas/onboarding`                                     | 2         | 3         | 2        | 0              |
| [14. Coach](#14-coach)                                       | none                                                   | 1         | —         | —        | —              |
| [15. Chat prototype](#15-chat-prototype)                     | none                                                   | 1         | —         | —        | —              |
| [Across machines](#across-machines)                          | several                                                | 2         | —         | —        | —              |

Labels used in the findings:

- **confirmed**: the PR says it was reproduced by hand in psql, as the acting user, in a transaction that was rolled back.
- **run only**: it comes from the tool's run, and the PR does not say it was reproduced.
- **read from code**: the PR or the `note` says it was read from the code and not run.
- A question about intent is one of the numbered questions. A finding that only raises a question is listed there, not twice.

The PRs differ in how much they reproduced. #910 and #911 reproduced every finding. #912 reproduced the serious ones. #908 reproduced every playlists finding. `atlas/requests` (#905) and the rewritten `atlas/friends` (#907) were not reproduced by hand.

## 1. Friendship

### Questions

1. **Does removing a friend hide earlier messages?** (§1, "Decide".) Today existing `chat_message` rows stay readable after `remove`, and only a new message checks `are_friends`. The chat page also marks messages read whatever the friendship's status is (`atlas/read-receipts` `note`, read from code). Pick one:
   - Hide them: the `chat_message` SELECT policy reads `are_friends`, and the friendship becomes a dimension of the read-receipts machine.
   - Keep them readable but frozen: no new read receipts after a remove. A guard on the `chat_message` UPDATE policy.
   - Keep them as they are: nothing changes.
2. **Does the compact row in `profile-with-relationship.tsx` offer remove, as `-relationship-actions.tsx` does?** (§1, "Decide".) Today it does not. This changes one component and no state.

### Findings

No open findings. `atlas/friends` matches the database in 64 of 64 attempts, and its nine probes and two races all held. While #907 was written, the spec found that an invite and the cancel after it can reach the server in the wrong order. #907 fixed this by queueing writes (`queueStrategy` in `sendFriendRequestAction`). The committed run was not reproduced by hand.

## 2. Review session stage

### Questions

3. **Is a review row fixed once written, or can a stage-1 correction change its score?** The §2 Ideal says "a review row's `stage`, `score` and `phrase_id` are fixed once written". In-place correction in stage 1 is designed and tested by a scene ("learner re-scores a card and the review row is corrected in place"). The two conflict (#912). Pick one:
   - Fixed: a correction inserts a new row, and the database refuses every update of `score`. The model loses the correction action and gains a row per correction.
   - Correctable: `score` may change while the session is in stage 1, and only `stage` and `phrase_id` are fixed. The Ideal item changes.
4. **May a new milestone carry a null stage?** Today the database accepts one (`NullStageA`, confirmed), and every device then falls back to the inferred stage. Migration 20260715140000 says the stage is non-null for every event the app emits, but its check allows null. The database also accepts a stage-0 milestone and `session_completed` at stage 2 (reproduced by the reviewer of #912). Yes: nothing changes. No: a check on `user_review_milestone`, and the model loses the `stage none` value for new rows.
5. **Do the multi-device cases need a guard in the database?** The spec is one device with a true clock. Probes show that two devices at the again-round offer leave a log of 1, 5, 4, 5, and that a device whose clock is behind cannot finish the session (both confirmed). The Ideal item "the database keeps milestones in order" says the order must hold. It does not say whether two devices may act on the same session at once. Pick one:
   - One device at a time: the model stays one device, and something has to keep a second device out of a session.
   - Several devices: the redesign models two devices, and the order of milestones needs a rule that does not trust a client's clock (see question 29).

### Findings

- **confirmed** Two devices at the again-round offer: the session ends complete with a log of 1, 5, 4, 5 and a stage-3 review after the first `session_completed`. Probe.
- **confirmed** A device whose clock is behind writes a completion that sorts before the stage-4 milestone, and cannot finish the session. Probe.
- **confirmed** The owner can rewrite the manifest, and move the session to another day or another language (`RewriteManifestA`, `MoveSessionA`, probes). `on update cascade` moves its milestones and reviews with it.
- **confirmed** The owner can change a review's stage within 1 to 3, its card, and its language. Probes.
- **confirmed** A milestone with a null stage is accepted (`NullStageA`).
- **confirmed** A stage-0 milestone and `session_completed` at stage 2 are accepted. Reproduced by the reviewer, not by the author.
- **run only** `StartsWithStart` breaks in the spec: `session_started` is fire and forget, and when it never lands a later milestone opens the log.
- **run only** `CompletesWhenDone` breaks in the spec: in stage 2, "Skip for today" walks to the end, and the effect writes stage 5 with the card unreviewed.
- **run only** `StageNeverBack` and `NoReviewAfterDone` hold only because of untested screen guards. The database reaches 160 and 32 states that break them.
- **run only** Two devices scoring the card in stage 1 both insert a scoring review. Probe.
- **run only** A review's `id`, `created_at`, `day_session` and `direction` can be updated. 1,796 steps are stopped only by the screens.

## 4. Card status

### Questions

6. **Is a card's `lang` tied to its phrase's language?** Today it can differ on insert and on update. With a Konkani and a Hindi deck, A can add both cards of a Konkani phrase to the Hindi deck (`atlas/cards` probes, confirmed in #911). Yes: a constraint or trigger on `user_card`, and the probes become refusals. No: nothing changes.
7. **Can the heart undo "learned"?** (§4, "Decide".) Today it turns `learned` into `active`. This changes one component's offer, not the stored states.

### Findings

- **confirmed** A can set a card's status to null (`ClearStatusA`).
- **read from code** A null status fails `CardSchema`, so the whole cards fetch fails.
- **confirmed** A can set one direction's status apart from the other (`SetForwardOnlyA`).
- **confirmed** An admin can change `only_reverse` under existing cards. After that, `addPhrasesToDeck` gives the two directions different statuses (`ToggleOnlyReverseAdmin`).
- **confirmed** A can add a forward card to an `only_reverse` phrase (`AddForwardA`).
- **confirmed** A can flip a card's direction when it has no reviews (`FlipDirectionA`). With reviews the foreign key refuses it. #911 found no way to orphan reviews, which §4 says can happen.
- **confirmed** A can move a card to another phrase, in any language (column probe of `phrase_id`).
- **confirmed** A can put a card in a deck of another language than its phrase. Probes.
- **confirmed** A can hard-delete cards (`EraseCardsA`).

## 5. Deck lifecycle

### Questions

8. **Does the database accept cards, reviews and sessions in an archived deck?** (§5, "Decide".) Today it does (`atlas/decks` probe "Review a card in an archived deck", confirmed). The review routes under `/learn/$lang` do not check for an archived deck either (read from code). No: `archived` becomes a guard on `user_card`, `user_review_session` and `user_card_review`, and a dimension of the cards and review-session models. Yes: nothing changes in the database, and §5's "Archived means archived everywhere" needs rewording.
9. **Can a deck's language change?** Nothing in the app changes it. The owner can change it while the deck has no cards, and the deck's review sessions follow it through `on update cascade` (confirmed). No: `lang` is fixed on `user_deck`. Yes: the cards' foreign key needs a cascade too, since a deck with cards cannot move today.
10. **May anyone outside the app refresh `meta_language`?** `refresh_meta_language()` is `security definer` and granted to `anon` and `authenticated`, so a visitor can refresh the view (`RefreshAsGuestB`, confirmed as `anon`). The app never calls it. `docs/database.md` asks for an `is_anonymous` check in a security definer function that writes public content; this one rebuilds a public view. No: revoke the grant. Yes: nothing changes.

### Findings

- **confirmed** `meta_language.learners` counts archived decks (`CountsActiveDecks` breaks).
- **confirmed** The view is refreshed only after an insert or delete on `user_deck` or `phrase`, not after an archive. Every deck or phrase insert waits on the view's lock, so those writes run one at a time across all users.
- **confirmed** Race: A and B start a deck in the same language at once, and `learners` ends at 1 with two decks.
- **confirmed** `refresh_meta_language()` can be called by `anon`.
- **read from code** The inline phrase creator adds cards to an archived deck and leaves it archived. The database accepts it.
- **confirmed** A deck with no cards can move to another language, and its review sessions move with it. Probe.
- **confirmed** A review session and a review in an archived deck are accepted. Probe.
- **confirmed** A can hard-delete a deck with no cards, and its cards (`EraseDeckA`, `EraseCardsA`). A can insert a deck already archived and set `created_at`.

## 6. Phrase draft and archive

### Questions

11. **What does archiving a phrase do to its children?** (§6, "Decide".) Today nothing cascades: cards, playlist links, comment links and translations stay, and `phrase_stats` still counts learners. A translation can still be added, archived and restored on an archived phrase, and adding one sends the author a `phrase_translated` notification for a phrase they cannot see (`atlas/translations`, confirmed). Answers that close the phrase add the phrase's `archived` flag as a guard on each child table, and as a dimension of the cards, translations, playlists and requests models.
12. **Can an admin set `draft` back to true?** (§6, "Decide".) Today they can (`UndraftAdmin`, confirmed). No: a guard on the admin update, and `draft` becomes one-way in the model.
13. **Which columns may an admin change on a phrase?** Today the admin update policy pins no columns: `id`, `added_by`, `lang`, `only_reverse`, `draft` and `created_at` can be written (confirmed). The app sends only `text` and `archived`. A change to `only_reverse` breaks the cards machine (§4). Pick: `text` and `archived` only, or a named wider set.
14. **May a guest declare fluency at all?** A guest can set a language to fluent with an update of `languages_known` alone (confirmed). The app offers the languages field to members only. `docs/database.md` lets a guest write their own `user_` tables, and §6 settles only which declarations give confirm rights, not whether a guest may make one. No: a guard on `user_profile` for guests, and the spec's `GuestDeclaresNoFluency` becomes a database rule. Yes: only the confirm-rights rule applies.

### Findings

- **confirmed** A guest declares fluency, signs up, and can confirm drafts at once. Probe.
- **confirmed** `confirm_draft_phrase` accepts a phrase that is already final, and moves its `updated_at`. Probe.
- **confirmed** An admin can set `draft` back to true (`UndraftAdmin`).
- **confirmed** A member can insert a phrase already archived, and set `created_at` and `updated_at` on insert. The admin update policy pins no columns.

## 7. Translation archive

### Questions

15. **Does an archived translation keep blocking the same text?** `unique_text_phrase_lang` covers archived rows, so once a translation is archived nobody can add the same text to that phrase in that language again (`atlas/translations` probe). Yes: nothing changes. No: the index becomes partial on live rows, and a restore needs the same guard as `phrase_tag`.

Archiving the parent phrase is question 11.

### Findings

- **confirmed** The owner restores a translation an admin archived, and nothing records who archived it. Probe.
- **confirmed** The owner can change a translation's `phrase_id`, `lang` and `id`.
- **confirmed** A member can insert a translation already archived, and set `created_at`.
- **confirmed** Adding a translation to an archived phrase sends its author a notification about a phrase they cannot see.
- **run only** Adding, archiving and restoring a translation of an archived phrase are stopped only by the app, and only after a refetch, since `phrase` is not on realtime.

## 8. Soft delete: requests, playlists, comments

### Questions

16. **Can a playlist take phrases from people other than its owner?** Today any member can add a phrase link to another person's playlist, and the owner cannot remove it (`atlas/playlists`, `LinkB`, `UnlinkByB`, confirmed in #908). The app shows the phrase controls to the owner only. Pick one:
    - Owner only: the link policies follow the playlist's owner, and the inferred invariant `OwnerChoosesPhrases` becomes a database rule.
    - Others contribute: the owner needs a way to remove what others added. The model gains a contributor and a removal by the owner.
17. **Can a removed comment come back?** §8's Ideal says "a removed comment stays removed". `atlas/requests-refactored` (#905), the one redesign written for this section, lets the comment's author restore it as a ghost (`RestoreCommentB`). The two disagree. Pick one:
    - Stays removed: `requests-refactored` drops `RestoreCommentB`.
    - The author can restore it: the Ideal item changes, and the restore needs rules for the blanked content and the deleted links.
18. **Does removing a playlist close it to new links and upvotes?** Today a removed playlist still accepts upvotes (confirmed), and the owner's page still offers Add phrase and the upvote button (read from code). §8 settles this for requests only. Yes: `deleted` becomes a guard on the link and upvote tables, as for requests. No: nothing changes.
19. **Can an owner or an admin restore a removed playlist?** Neither can today: `phrase_playlist` has no admin UPDATE policy, and the owner's policy is one way. Requests let an admin restore. Pick: nobody, the admin, or the owner.
20. **Is a playlist's `lang` fixed after creation?** Today the owner can change it (column probe). Yes: a guard on the update. No: nothing changes.
21. **Should the database hold the rules `create_comment_with_phrases` holds?** A direct insert can link more than four phrases to one comment, and can name a different request from the comment's own (`atlas/requests` probes, run only). The intents come from the RPC, not from a written rule. Yes: constraints or triggers on `comment_phrase_link`. No: nothing changes.

### Findings

From `atlas/playlists` (#908), every finding reproduced:

- **confirmed** Any member can add a phrase link to another person's playlist, and the owner cannot remove it.
- **confirmed** The owner can set `upvote_count` on insert and on update.
- **confirmed** The owner can hard-delete a playlist, which cascades to everyone's links and upvotes. Links and upvotes can be hard-deleted too.
- **confirmed** A removed link can be restored, the same phrase can be linked twice, and a link's author can change its `playlist_id` and `phrase_id`.
- **confirmed** A removed playlist still accepts upvotes.
- **read from code** The owner's page offers Add phrase and the upvote button on a removed playlist.

From `atlas/requests` (#905), nothing reproduced by hand:

- **run only** Upvotes, comments and phrase links on a removed request are stopped only by the app (`UpvoteA`, `UpvoteB`, `CommentB`, `CommentPhraseB`, `AttachB`).
- **read from code** The guard comment on those actions in `Requests.qnt` says the app stops showing a removed request. That is wrong for the request's owner: the select policy returns an owner's removed rows, and the request page does not check `deleted` (#912, `atlas/comment-upvotes` `note`). So `UpvoteA`, A's own upvote, has no guard in the app.
- **run only** A commenter can restore a removed comment (`RestoreCommentB`), and a removed comment can take new content (probe "Write on a removed comment").
- **run only** A commenter can hard-delete a comment, and the cascade erases other people's replies. Probe.
- **run only** Comments, phrase links and upvotes can be hard-deleted (`EraseCommentB`, `EraseLinkB`, `EraseUpvoteB`).
- **run only** The owner can set a request's `upvote_count`, `lang` and `message_id`. A commenter can move a comment to another request or parent, and set its `upvote_count`.
- **run only** A link can name a different request from its comment's, and a comment can carry more than four phrases. Probes.

`atlas/requests-refactored` is the redesign: 432 of its 4,416 attempts differ from today's database, and that list is the refactor.

## 9. Upvotes, links and tags

### Questions

22. **Is a removed link restored, or added again as a new row?** Today the app never restores a link: adding the phrase or tag again inserts a new row. The database lets the link's author restore one on `playlist_phrase_link`, `comment_phrase_link` and `phrase_tag` (`atlas/playlists`, `atlas/requests`, `atlas/phrase-tags`). §9 asks only that a restore not duplicate a live link, and that a link to a tombstoned comment stay deleted. Pick one:
    - New row: a removed link is final, and the update policies allow only live → deleted.
    - Restore: the app restores a removed link, and the update policies keep allowing it.
23. **Who may remove and restore a phrase tag link?** The update policy lets the person who added a link remove it and set it back to live, including after an admin removed it (`RemoveOwnA`, `RestoreOwnA`, confirmed). The app shows a remove button only on the admin phrase page. Pick: the admin only, as the app does; or the admin and the tagger, as the policy does. If the tagger may restore, decide whether an admin's removal sticks, as §7 requires for translations.
24. **Are a phrase's tags in the phrase's language?** Today a tag of one language can be linked to a phrase of another (probe, confirmed). The tags dialog lists and creates tags in the phrase's language only. Yes: a check on `phrase_tag`. No: nothing changes.

### Findings

From `atlas/comment-upvotes` (#912):

- **confirmed** The comment's owner can set its `upvote_count` to any value, so `CountIsRight` holds for the app's actions only (`SetCountB`).
- **confirmed** A member can upvote a comment on a removed request, including a removed reply. Probe.
- **run only** A can hard-delete an upvote (`EraseVoteA`). 124 steps are stopped only by the app.
- **read from code** The request's owner still gets the page of a removed request, with its comment box and thumbs. Another person's client drops it only after a refetch.

From `atlas/message-tags` (#912), nothing reproduced:

- **run only** An admin can link an archived tag. Only the admin screens stop it. Probe.
- **run only** An admin can hard-delete a link or a tag (`EraseLinkAdmin`, `EraseTagAdmin`).
- **run only** A tag's `archived` can be set on insert, and its `sort_order` and `created_at` on update. A link's `deleted` can be set on insert.

From `atlas/phrase-tags` (#911), every finding reproduced:

- **confirmed** An admin can hard-delete a tag link (`EraseAdmin`).
- **confirmed** The person who added a link can remove it and restore it.
- **confirmed** A member can insert a link already removed, and set `created_at` on `phrase_tag` and `tag`.
- **confirmed** A tag of one language can be linked to a phrase of another. Probe.
- **read from code** `tag` is not on realtime. With a stale tag list, a new tag whose name exists fails the whole add.

## 10. Read receipts

### Questions

None of its own. Whether removing a friend hides earlier messages is question 1.

### Findings

From `atlas/read-receipts` (#910), every finding reproduced:

- **confirmed** The recipient can set a message's `read_at` back to null, or to a year in the past.
- **confirmed** The recipient can rewrite a message's `content`, `message_type`, `lang`, `phrase_id`, `request_id`, `playlist_id`, `related_message_id`, `created_at` and `id`.
- **confirmed** The recipient can change `sender_uid` to a third person.
- **confirmed** The owner can set a notification's `read_at` back to null, and rewrite its `type`, `actor_uid`, `request_id`, `comment_id`, `phrase_id`, `created_at` and `id`.
- **confirmed** The sender can insert a message with `read_at` already set, and set `created_at`.
- **read from code** An unfriended person can still open the thread and mark it read.

## 13. Onboarding and intros

### Questions

25. **May an account that has not finished onboarding use the rest of the app?** (§13, "Decide".) Today only the sidebar nudge and `/getting-started` read `flags['needs-onboarding']`, the nudge can be dismissed, and nothing in `base.sql` reads the flag. No: the flag becomes a guard, and a dimension of every other machine's model. Yes: nothing changes, and the flag stays a nudge.
26. **Can a user set the onboarding flag back to true?** (§13, "Decide".) Today nothing guards it (`ReflagA`, run only). No: a guard on `user_profile`, and the flag is one-way in the model. Yes: nothing changes.

### Findings

From `atlas/onboarding` (#912):

- **confirmed** A guest can choose a username and a photo by deleting the profile and inserting it again. Both show on `public_profile`. `guard_anonymous_profile` fires before update only. Probe.
- **confirmed** A user can delete their own profile. The cascade removes other people's rows too: B's comment on A's request, B's chat message to A, and both friendship rows. Probe.
- **confirmed** A user can insert the profile again (`RecreateProfileA`). Migration 20260520120000 says the client never creates a profile.
- **run only** A can set the flag back to true (`ReflagA`).
- **run only** A guest can dismiss the nudge. Only the screen stops it (`DismissA`).

## 14. Coach

Not modelled.

27. **Can the deck stage return to `building` or `ready`?** (§14, "Decide".) Today, once any review exists, it cannot. This changes the derived page state, not stored data.

## 15. Chat prototype

Not modelled.

28. **Does `resetConversation` clear `dismissedSuggestionsByLang` and `inputByLang`?** (§15, "Decide".) Today it leaves them. This changes one store action.

## Across machines

29. **Does the server set `created_at` on every table, as `cap_friend_request_action_created_at` does for friendships?** Today a client chooses `created_at` on most tables: phrases, translations, requests, comments, playlists, links, tags, decks, chat messages, profiles, and review milestones and reviews. `docs/database.md` caps `updated_at` on insert, but says nothing about `created_at`. The review session orders milestones by `created_at`, so a client clock that is behind keeps a session from finishing (question 5). Yes: a trigger per table, and the review-session model can trust the order. No: each machine that orders by `created_at` needs another ordering.
30. **May an insert create a row that is already removed or archived?** Today a member can insert a phrase, translation, deck or message tag already archived, and a request, comment, playlist or link already deleted (column probes in seven folders). The app never sends this. #910 asked it for phrases only. No: a check on each insert, and each model loses a step from none to removed. Yes: nothing changes.

## Already answered

These came up in the PRs, and a written rule answers them. A row that breaks the rule is a finding above.

- Should hard DELETE policies go on playlists, links, upvotes, decks, cards, tags and profiles? `docs/database.md`: users never hard delete. §8 and §9 have it as an Ideal item.
- May an owner restore what an admin archived? §7's Ideal: "An admin's archive sticks."
- May a guest choose a username through the profile? `docs/database.md`: a column that shows on `public_profile` belongs in `guard_anonymous_profile`.
- May the review session row change after it is written? `docs/database.md` lists `user_review_session` as append-only, and §2 says the manifest is written once.
- May a deleted request take new comments and upvotes? §8's Ideal: no.

## Checks that need production data

These are not decisions. A query against production answers each.

- Do the existing `friend_request_action` rows satisfy the three `NOT VALID` check constraints? If so, validate them (§1).
- Are there cards with one direction missing on a phrase that is not `only_reverse`? That decides whether the `addPhrasesToDeck` divergence in §4 happens outside an admin edit (#911).
