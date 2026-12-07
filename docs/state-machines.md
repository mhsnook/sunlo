# State machines

This is a catalogue of the state machines in Sunlo, the explicit ones and the implicit ones. Each section describes a machine as it works now: its states, its transitions with the code that causes them, its guards, and where the state is stored.

Each section ends with **Ideal**, a checklist of how the machine should behave, so the catalogue doubles as a feature list:

- A checked item holds today. It names what holds it.
- An unchecked item is a known gap. It says what happens today instead.
- An item that starts with "Decide" is an open question, not a known fault.
- An unchecked item that names a spec in `atlas/` is broken today, and that spec's committed run shows it.

The gaps were found by reading the code on 2026-11-29, not by running it, so check one before you fix it. When a change closes a gap, tick its box in the same PR.

The state atlas (`atlas/`, `packages/state-atlas/`) checks some machines against a plain Postgres with Sunlo's schema, acting as a signed-in user or a guest through the `authenticated` role. That database has no GoTrue, PostgREST or Realtime. A section whose state the atlas cannot reach has a **Not modelled** paragraph before its Ideal list: where the state lives, why the atlas cannot act on it, and what was tried.

The open questions the atlas raised, the "Decide" items among them, and a record of each spec's findings with how far each was checked, are in [`docs/state-machine-questions.md`](state-machine-questions.md).

References name a file and a symbol rather than a line, because lines move. `base.sql` means `supabase/schemas/base.sql`.

## Summary

| Machine                                                            | Now                                                    | Ideal                                                          | Enforced by                      |
| ------------------------------------------------------------------ | ------------------------------------------------------ | -------------------------------------------------------------- | -------------------------------- |
| [1. Friendship](#1-friendship)                                     | Each person's answer, and a status read from both      | Friends only with both people's consent                        | RLS, check constraints           |
| [2. Review session stage](#2-review-session-stage)                 | A milestone log, an inferred stage, and an effect      | The stage only moves forward, and only from evidence           | Nothing                          |
| [3. Review cursor](#3-review-cursor)                               | A persisted index per language and day                 | One cursor per user, inside the manifest                       | The UI disables buttons          |
| [4. Card status](#4-card-status)                                   | Any status to any other, per direction                 | One defined status per phrase, changed in one place            | Nothing                          |
| [5. Deck lifecycle](#5-deck-lifecycle)                             | No deck, active, archived                              | Archived means archived everywhere                             | Nothing                          |
| [6. Phrase draft and archive](#6-phrase-draft-and-archive)         | Two flags, and an RPC that confirms drafts             | A phrase cannot skip confirmation                              | RPC, RLS                         |
| [7. Translation archive](#7-translation-archive)                   | The owner or an admin toggles it                       | An admin's archive sticks                                      | RLS                              |
| [8. Soft delete](#8-soft-delete-requests-playlists-comments)       | A boolean `deleted`                                    | Updates change only `deleted`, and nothing is hard-deleted     | RLS, triggers                    |
| [9. Upvotes, links and tags](#9-upvotes-links-and-tags)            | Live ↔ deleted                                         | The same guards and unique indexes on every table              | Trigger and indexes, some tables |
| [10. Read receipts](#10-read-receipts)                             | Unread → read                                          | A recipient can only mark a row read                           | RLS                              |
| [11. Auth and identity](#11-auth-and-identity)                     | Loading, visitor, guest, account                       | One state value, and a user switch clears everything           | Types, partly                    |
| [12. Guest signup](#12-guest-signup)                               | A dialog driven by the URL, and form → sent            | One navigation per path                                        | Nothing                          |
| [13. Onboarding and intros](#13-onboarding-and-intros)             | A profile flag, and intro status in localStorage       | Navigate after the write persists, and keep intros per user    | Nothing                          |
| [14. Coach](#14-coach)                                             | A Flue turn loop, and page state derived in `useCoach` | One turn at a time, through its page actions                   | Worker guards                    |
| [15. Chat prototype](#15-chat-prototype)                           | A zustand store per language                           | A failed turn reads differently from an empty one              | Nothing                          |
| [16. Realtime channels](#16-realtime-channels)                     | Mounted or not, with the channel status untracked      | Tracked status, catch-up after a reconnect, and ordered writes | Nothing                          |
| [17. Smaller machines](#17-smaller-machines)                       | Dialog modes, imports, mutation states                 | Each dialog opens in its final mode                            | Varies                           |
| [18. Worker pipelines](#18-worker-pipelines)                       | Requests with no saved state, and an embedder          | Every corpus row gets an embedding                             | Rate limits, validation          |
| [19. Release and preview process](#19-release-and-preview-process) | Feature branch → squash merge → deploy                 | The merge method and the preview lifecycle are enforced        | CI, partly                       |

[20. Patterns that recur](#20-patterns-that-recur) groups the gaps by cause.

---

## 1. Friendship

Two answers, one from each person, and a status read from both. `atlas/friends` models this machine and checks it against the database (`pnpm atlas run friends`). Its open questions are in [the question list](state-machine-questions.md#1-friendship).

**Storage.** An append-only log, `friend_request_action`, with actions from the enum `friend_request_response`. Each action is its writer's answer about the pair: `invite` and `accept` say "yes", and `decline`, `cancel` and `remove` say "no" (`ANSWER_OF` in `src/features/social/friendship.ts`). Clients cannot update or delete rows.

**The rule.** A "yes" counts while it is newer than every "no" in the pair. Two people are friends when both have a "yes" that counts, and the request is pending when only one has. The view `friend_summary` reads the status with this rule, and `are_friends()` reads the view. The client repeats the rule in `src/features/social/friend-summary-fold.ts`.

```mermaid
stateDiagram-v2
	[*] --> unconnected
	unconnected --> pending_by_me: I say yes (invite)
	unconnected --> pending_by_them: they say yes
	pending_by_me --> unconnected: anyone says no (cancel, decline)
	pending_by_me --> friends: they say yes (accept, or their own invite)
	pending_by_them --> friends: I say yes (accept)
	pending_by_them --> unconnected: anyone says no (decline, cancel)
	friends --> unconnected: anyone says no (remove)
```

`pending_by_me` and `pending_by_them` are one status, `pending`, seen from the two sides. In a pending pair the newest action is always the asker's, so `most_recent_uid_by` gives the direction.

**Guards.** The server stores every action and refuses none, so a client can show an action before the server stores it. What the database still enforces:

- RLS on insert requires `uid_by = auth.uid()` and that the caller is one side of the pair.
- Three `NOT VALID` check constraints: `friend_request_action_canonical_pair` (`uid_less < uid_more`), `friend_request_action_parties` (the two uids are the pair's two members, so not the same person) and `friend_request_action_has_type`.
- The trigger `cap_friend_request_action_created_at` caps `created_at` at the server's clock. A stamp from the past stands, but it only weakens its writer's own answer: a "yes" from the past counts less, and a "no" from the past cancels less.

**Client.** `useFriendRequestAction` (`src/features/social/hooks.ts`) offers the buttons in `FRIENDSHIP_OFFERS` (`src/features/social/friendship.ts`) and writes through `sendFriendRequestAction` (`src/features/social/collections.ts`). The write is optimistic, and a `queueStrategy` sends one action at a time in click order. A pair takes no new action while one is on its way to the server, and the buttons are disabled for that round trip. The state is `unknown` until the action log loads, and `unknown` offers no buttons.

**Terminal states.** None. A pair that is `unconnected` can always invite again.

**Ideal.**

- [x] A person can only act as themselves, on a pair they belong to. RLS on insert.
- [x] Friends means both people said "yes" after the newest "no" from either of them. The rule in `friend_summary` and the fold; `friend-summary-fold.test.ts`.
- [x] Once a person's "no" is stored, their earlier "yes" does not count, whatever the other person sends and stamps. A back-dated stamp only weakens its writer's own answer, and a future one is capped.
- [x] The database refuses a reversed pair and a self-invite. `friend_request_action_canonical_pair` and `friend_request_action_parties`, for new rows.
- [x] The server sets the order of actions. `cap_friend_request_action_created_at`, and a `created_at` default of `clock_timestamp()`, so a later action in the same transaction never gets an earlier stamp.
- [x] The view and the client fold break ties the same way: by `created_at`, then `id`.
- [x] Concurrent actions need no lock. The status depends only on the stamps, so a cancel that races an accept leaves the accepter asking, never friends.
- [x] A component offers only actions that `FRIENDSHIP_OFFERS` allows for the state. `act()` refuses any other. Each component shows its own subset by hand: the compact row in `profile-with-relationship.tsx` offers no remove, and `accept-invite.tsx` shows a form.
- [x] A client's own actions reach the server in the order the person took them. `queueStrategy` in `sendFriendRequestAction`.
- [x] A quick second click cannot act on a state the server has not stored. `pairsInFlight` in `useFriendRequestAction`, and the buttons read `isPending`.
- [x] The other person's "yes" toasts only when it makes you friends. `useSocialRealtime` reads the resulting status.
- [x] Both people converge on the status the log holds, whatever order realtime delivers rows in. The status depends only on the set of rows, not their arrival order.
- [ ] Existing rows satisfy the check constraints. They are `NOT VALID`, so rows from before the migration are not checked. Run `alter table friend_request_action validate constraint ...` once a query finds no bad rows.
- [ ] A client shows only a status the log has. Today a client shows its own action before the server stores it, and the other person's rows arrive late, so it can briefly show a status the log never had. This is accepted: the client renders incomplete data, and it catches up.
- [ ] Decide whether `remove` hides earlier messages. Today existing `chat_message` rows stay readable, and only new messages check `are_friends`.
- [ ] Decide whether the compact row in `profile-with-relationship.tsx` offers remove, as `-relationship-actions.tsx` does.

## 2. Review session stage

The largest machine in the app. Its state is spread over four places: the milestone log, the inferred stage, the review cursor (§3), and the `stage` column on each review row. Read `src/features/review/docs.md` with this section.

`atlas/review-session` models the session row, the milestone log and the reviews of one card, and checks them against the database (`pnpm atlas run review-session`). Its findings and open questions are in [the question list](state-machine-questions.md#2-review-session-stage).

**States.** `ReviewStages` in `src/features/review/review-utils.ts`:

| Stage | Meaning                                    |
| ----- | ------------------------------------------ |
| 1     | First pass through the manifest            |
| 2     | Going back for cards that were skipped     |
| 3     | Offer screen for re-reviews of Again cards |
| 4     | Re-reviews                                 |
| 5     | Done                                       |

**Storage.**

- `user_review_session`: one row per day and language, with the manifest. It is meant to be written once.
- `user_review_milestone`: an append-only log. `event` is `session_started`, `stage_advanced` or `session_completed`, and `stage` is 0–5. The current stage is the `stage` of the newest milestone (`useReviewStage` in `src/features/review/hooks.ts`).
- When no milestone exists, or the newest one has a null `stage`, `mapToStats` infers a stage: `reviewed < count ? 1 : again === 0 ? 5 : 4`.

```mermaid
stateDiagram-v2
	[*] --> 1: Start (session row, then session_started)
	1 --> 2: Review skipped cards
	1 --> 3: Skip step 2
	1 --> 4: Review cards (all reviewed, some Again)
	2 --> 2: Skip for today (cursor moves on)
	2 --> 4: Review cards
	3 --> 4: Review cards
	3 --> 5: Skip step 3
	4 --> 5: Skip for today
	1 --> 5: nothing left to do (effect)
	2 --> 5: nothing left to do (effect)
	4 --> 5: nothing left to do (effect)
	5 --> [*]
```

**Transitions.**

- Start: the mutation in `src/routes/_user/learn/$lang.review.index.tsx` inserts the session row, then in `onSettled` inserts `session_started` with stage 1 and calls `init` on the cursor.
- Buttons on the complete screen: `src/components/review/when-review-complete-screen.tsx`. It shows variant `a` (unreviewed cards and stage < 2), `b` (Again cards and stage < 5) or `c`.
- An effect on that screen writes stage 5 when variant `c` shows and the stage is below 5.
- "Skip for today" in `src/routes/_user/learn/$lang.review.go.tsx`.
- `useUpdateReviewStage` writes `session_completed` for stage 5 and `stage_advanced` otherwise.

**Review rows.** `user_card_review.stage` is a second scale, 1–3: 1 = first pass, 2 = go-back pass, 3 = again-round. `useReviewMutation` maps session stages 1 and 2 to row stages 1 and 2, and stage 3 or above to row stage 3. Below stage 3, a review of a card already reviewed today updates the row (a correction) or does nothing (same score). From stage 3, every review inserts.

**Ideal.**

- [ ] Every device reads the same stage from the same data, in any sync order. Today the inferred stage never yields 2 or 3. If the `session_started` insert fails, or has not synced to another device, an all-reviewed session with Again cards skips the stage 3 offer.
- [ ] A failed stage write cannot loop. Today, if an optimistic stage-5 milestone rolls back, the stage drops below 5 and the effect fires again. Nothing backs off.
- [ ] A session completes only when no card is left unreviewed or due again. Today, in stage 2, "Skip for today" walks to the end. Variant `a` needs stage < 2, so with no Again cards the effect completes the session while cards stay unreviewed. `atlas/review-session` shows it: `CompletesWhenDone` breaks in the spec.
- [ ] A failed Start shows an error and can be retried. Today it throws from `onSettled` with no toast, and `sessionJustCreatedRef` stays true for that mount.
- [ ] The database keeps milestones in order. Today `session_completed` can come first, the stage can go backwards, and reviews can be inserted into a completed session. `atlas/review-session` shows all three: `StartsWithStart` breaks in the spec, and the database reaches states that break `StageNeverBack` and `NoReviewAfterDone`.
- [ ] The manifest is written once. Today `user_review_session` has an owner UPDATE policy with no WITH CHECK, so the manifest can be rewritten. `atlas/review-session` shows it (`RewriteManifestA`).
- [ ] A review row's `stage`, `score` and `phrase_id` are fixed once written. Today the owner can update them. `atlas/review-session` shows `stage` and `phrase_id` changing (probes). Whether `score` may change in a stage-1 correction is an open question.

## 3. Review cursor

**Where.** A zustand store with `persist`, `src/features/review/store.ts`. State: `{ lang, dayString, countCards, currentCardIndex }`. localStorage key: `sunlo-review:<lang>-<dayString>`.

**States.** `currentCardIndex = -1` means "not started in this browser". `0 … count-1` is a card. `count` is the end, which shows the complete screen.

**Transitions.**

- `init`: -1 → an index. It runs once: it does nothing when the index is not -1, and throws when `lang` or `dayString` do not match.
- `gotoIndex`, `gotoNext`, `gotoPrevious`, `gotoEnd`.
- `$lang.review.go.tsx` re-seeds the cursor from `stats.index` on mount and on each stage change. `resumeIndexForStage` puts the cursor at `count` for stages 3 and 5.

**Route guards.**

- `/go` with index -1 or no manifest → the review index route.
- The review index route: complete → the complete screen; index ≠ -1 → `/go`; otherwise → `ContinueReview`.
- `/preview` with no manifest → the review index route.

**Not modelled.** The cursor lives in localStorage, in the browser. The atlas acts only on database rows, so it has nothing to act on. Not tried. The cursor is a state domain outside the database, so it is a candidate for a redesign that handles it once, not reactively.

**Ideal.**

- [ ] Each user has their own cursor. Today the keys are not scoped to a user, and nothing removes them: neither `clearPersistedUserData` nor `resetUiPrefs`. A second user on the same device, day and language inherits the first user's cursor.
- [ ] Every part of the app agrees on which day it is. Today `dayString` is fixed at mount (`useState(todayString)` in `$lang.review.tsx`), but `active-review-callout.tsx` reads `todayString()` live. The two disagree across the 4am cutoff.
- [ ] The cursor stays inside the manifest. Today `gotoNext` and `gotoPrevious` have no bounds checks, and the UI disables the buttons instead.
- [ ] `init` uses the index it is given. Today `init` runs only once, so it ignores the index `ContinueReview` passes. The re-seed in `/go` hides this.

## 4. Card status

`atlas/cards` models one phrase and A's two cards of it, and checks them against the database (`pnpm atlas run cards`). Its findings and open questions are in [the question list](state-machine-questions.md#4-card-status).

**Storage.** `user_card.status`, enum `card_status`: `active`, `learned`, `skipped`. The default is `active`. One row per direction (`forward`, `reverse`), but the UI shows one status per phrase. The UI also has two implicit states: no card, and no deck (§5).

**Transitions.** Any status can move to any other status. Nothing in the database guards them.

| Where                                                                        | What it does                                                                                                                                                  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CardStatusDropdown` (`src/components/card-pieces/card-status-dropdown.tsx`) | Any status. With no deck or an archived deck, it holds the pick in `pendingStatus` and opens `StartLearningDialog`. With no card, it inserts both directions. |
| `CardStatusHeart` (same file)                                                | Toggles between `active` and `skipped`. On a `learned` card it sets `active`.                                                                                 |
| Review context menu (`src/components/review/review-single-card.tsx`)         | Toggles `learned` or `skipped` against `active`. It writes directly, not through `updateCardsStatus`.                                                         |
| Manage deck (`src/routes/_user/learn/$lang.manage-deck.tsx`)                 | Every status except the current one.                                                                                                                          |
| `addPhrasesToDeck` (`src/features/deck/mutations.ts`)                        | Missing → `active`; `skipped` → `active`; `learned` stays `learned`.                                                                                          |

**Derived.** `phrase_stats` counts a learner only when the status is `active` or `learned`. `updateCardsStatus` (`src/features/deck/card-status.ts`) adjusts `count_learners` optimistically.

**Ideal.**

- [ ] Every card has a defined status. Today `status` is nullable, and a null status drops out of the stats. `atlas/cards` shows it (`ClearStatusA`).
- [ ] The two directions of a phrase share one status, as `src/features/deck/hooks.ts` assumes. Today `addPhrasesToDeck` gives a new reverse card `active` while the forward card is `learned`. `atlas/cards` shows the directions split (`SetForwardOnlyA`, and `ToggleOnlyReverseAdmin` followed by `addPhrasesToDeck`).
- [ ] Decide whether the heart can undo "learned". Today it turns `learned` into `active`.
- [ ] Every status change goes through `updateCardsStatus`. Today the review context menu skips the `count_learners` adjustment and the same-status no-op.
- [ ] A card's direction is fixed, and matches the phrase. Today the owner can update `direction`, which the review FK then blocks or orphans, and `phrase.only_reverse` is not enforced against forward cards. `atlas/cards` shows both (`FlipDirectionA`, `AddForwardA`). It found no way to orphan reviews: the foreign key refuses a flip once a card has reviews.

## 5. Deck lifecycle

`atlas/decks` models one deck, whether it holds cards and whether `meta_language` counts it, and checks them against the database (`pnpm atlas run decks`). Its findings and open questions are in [the question list](state-machine-questions.md#5-deck-lifecycle).

**Storage.** `user_deck.archived`. The client sees three states: no deck, active, archived.

**Transitions.**

- none → active: `ensureDeck` (`src/features/deck/mutations.ts`), and copies of the same logic in `$lang.phrases.new.tsx`, `$lang.bulk-add.tsx` and `StartLearningDialog`.
- active ↔ archived: `src/routes/_user/learn/-archive-deck-button.tsx`.
- archived → active: adding a card through `ensureDeck`.

**Ideal.**

- [x] Adding a card to an archived deck unarchives it. `ensureDeck`.
- [ ] Every way to add a card treats an archived deck the same way. Today `src/components/phrases/inline-phrase-creator.tsx` treats an archived deck as `hasDeck`, so it adds cards to a deck the learner cannot see. `atlas/decks` models it (`AddPhraseInlineA`): the database accepts the cards, and the app's part was read from the code.
- [ ] Decide whether the database accepts cards, reviews and sessions in an archived deck. Today it does.
- [ ] `meta_language.learners` counts only active decks. Today it counts archived decks too. `atlas/decks` shows it (`CountsActiveDecks`).
- [ ] The create-or-unarchive logic lives in one place. Today it exists in four.

## 6. Phrase draft and archive

Two independent flags on `phrase`.

`atlas/phrases` models one phrase, its two flags and who can confirm it, and checks them against the database (`pnpm atlas run phrases`). Its findings and open questions are in [the question list](state-machine-questions.md#6-phrase-draft-and-archive).

**Draft.** `draft = true` → `draft = false` through the RPC `confirm_draft_phrase`. The RPC refuses anonymous callers and archived phrases, and requires an admin or a caller with the phrase's language at `fluent`. Client: `src/features/phrases/mutations.ts`.

**Archive.** Live ↔ archived, admin only (`src/components/cards/admin-archive-phrase.tsx`). An archived phrase is visible only to admins, and it leaves `feed_activities`, `search_text_index` and `search_by_query`. Triggers re-embed the phrase and refresh the text index when `archived` changes.

**Ideal.**

- [x] Only an admin, or a caller fluent in the phrase's language, confirms a draft. `confirm_draft_phrase`.
- [x] Only an admin archives a phrase, and an archived phrase leaves the feed and search. RLS and triggers.
- [ ] A phrase cannot skip confirmation. Today the client chooses `draft` on insert, and the INSERT policy does not constrain it.
- [ ] `confirm_draft_phrase` confirms only drafts. Today it does not check `draft = true`. `atlas/phrases` shows it (probe "Confirm a phrase that is not a draft").
- [ ] Decide whether an admin can set `draft` back to true. Today they can.
- [ ] Decide what archiving a phrase does to its children. Today nothing cascades: cards, playlist links, comment links and translations stay, and `phrase_stats` still counts learners.
- [ ] Confirm rights need fluency that a registered account declared. Today an anonymous user can set a language to `fluent`, and after the user registers, that fluency gives confirm rights at once. `atlas/phrases` shows it (probe "Declare fluency as a guest, sign up, then confirm").

## 7. Translation archive

`atlas/translations` models one phrase and A's and B's translations of it, and checks them against the database (`pnpm atlas run translations`). Its findings and open questions are in [the question list](state-machine-questions.md#7-translation-archive).

**Storage.** `phrase_translation.archived`. Live ↔ archived, by the owner or an admin (`src/components/card-pieces/add-translations.tsx`). An archived translation is visible only to its owner and admins.

**Ideal.**

- [x] Only the owner or an admin archives a translation. RLS.
- [ ] An admin's archive sticks. Today the owner can unarchive a translation that an admin archived, and nothing records who archived it. `atlas/translations` shows it (probe "An admin's archive sticks").
- [ ] A translation's `phrase_id` and `lang` are fixed. Today the owner UPDATE policy lets the owner change both. `atlas/translations` shows it (column probes).

## 8. Soft delete: requests, playlists, comments

All three use a boolean `deleted`. No table has `deleted_at`.

Two specs cover this section. `atlas/requests` models one request, its upvotes, one comment and that comment's phrase link (`pnpm atlas run requests`). `atlas/playlists` models one playlist, one phrase link and its upvotes (`pnpm atlas run playlists`). `atlas/requests-refactored` is a redesign of requests, run against the same database. Their findings and open questions are in [the question list](state-machine-questions.md#8-soft-delete-requests-playlists-comments).

The old phrase-request lifecycle (`pending`, `fulfilled`, `cancelled`) was dropped from the database. `PhraseRequestStatusEnumSchema` in `src/features/requests/schemas.ts` is still exported, but nothing uses it.

| Table             | Owner                   | Admin            | Hard delete         | Notes                                                                                |
| ----------------- | ----------------------- | ---------------- | ------------------- | ------------------------------------------------------------------------------------ |
| `phrase_request`  | live → deleted, one way | both ways        | no policy           | Admin restore is in `$lang.requests.$id.lazy.tsx`.                                   |
| `phrase_playlist` | live → deleted, one way | no UPDATE policy | owner policy exists | The hard delete cascades links and upvotes.                                          |
| `request_comment` | live → removed          | —                | owner policy exists | Triggers blank `content` and soft-delete the comment's phrase links on false → true. |

A removed comment is a tombstone: it keeps its place in the thread with empty content.

**Ideal.**

- [x] A removed comment keeps its place in the thread, with blank content. Triggers.
- [ ] An owner update changes only the columns it means to. Today the owner UPDATE policies pin no columns: a requester can set `upvote_count`, and a commenter can move a comment to another request or parent. `atlas/requests` and `atlas/playlists` show it (column probes).
- [ ] A removed comment stays removed. Today a commenter can set `deleted` back to false, and the content stays blank and the links stay deleted. `atlas/requests` shows it (`RestoreCommentB`).
- [ ] A tombstone cannot take new content. Today the blanking trigger fires only on false → true, so a later update can write new content onto it. `atlas/requests` shows it (probe "Write on a removed comment").
- [ ] Removing a comment never removes its replies. Today a hard delete of a comment cascades to every reply. `atlas/requests` shows it (probe "Erase a comment that has other people's replies").
- [ ] Nothing is hard-deleted, as `docs/database.md` says. Today playlists and comments have hard DELETE policies. `atlas/playlists` and `atlas/requests` show it (`ErasePlaylistA`, `EraseCommentB`).
- [ ] A deleted request takes no new comments or upvotes. Today both can still be added, and they send notifications. `atlas/requests` shows both stopped only by the app. It does not follow the notifications.

## 9. Upvotes, links and tags

Three specs cover this section: `atlas/comment-upvotes`, `atlas/message-tags` and `atlas/phrase-tags` (`pnpm atlas run <feature>`). Request upvotes and comment links are in `atlas/requests`, and playlist links and upvotes in `atlas/playlists` (§8). Their findings and open questions are in [the question list](state-machine-questions.md#9-upvotes-links-and-tags).

**Upvotes.** `phrase_request_upvote`, `phrase_playlist_upvote` and `comment_upvote`. States: none → upvoted ↔ not upvoted. The client toggles `deleted` (`upvote-request-button.tsx` and its siblings). The trigger `guard_soft_delete_only` allows only `deleted` to change. Count triggers keep `upvote_count` in step.

**Links and tags.** `comment_phrase_link`, `playlist_phrase_link`, `phrase_tag` and `message_tag_link`: live ↔ deleted. A partial unique index on live rows blocks a restore that would duplicate a live `phrase_tag` or `message_tag_link`.

**Ideal.**

- [x] An upvote update changes only `deleted`, and `upvote_count` stays in step. `guard_soft_delete_only` and the count triggers. `atlas/comment-upvotes` holds both for every upvote write. The comment's owner can still set `upvote_count` directly (`SetCountB`), which the first item of §8 covers.
- [x] A restore cannot duplicate a live `phrase_tag` or `message_tag_link`. Partial unique indexes.
- [ ] An upvote notifies once. Today each toggle back on sends a new `request_upvoted` notification.
- [ ] Nothing is hard-deleted. Today hard DELETE policies remain on the upvote tables and on all four link tables. `atlas/requests`, `atlas/playlists`, `atlas/comment-upvotes`, `atlas/phrase-tags` and `atlas/message-tags` show it (their `Erase` actions).
- [ ] A playlist link cannot move to another phrase or playlist. Today `playlist_phrase_link` has no `guard_soft_delete_only`. `atlas/playlists` shows it (column probes, and probe "Move a phrase link onto someone else's playlist").
- [ ] No two live links join the same pair. Today `playlist_phrase_link` and `comment_phrase_link` have no partial unique index. `atlas/playlists` shows it for `playlist_phrase_link` (probe "Add the same phrase twice").
- [ ] A link to a tombstoned comment stays deleted. Today it can be restored. `atlas/requests` shows it: the database reaches states that break `LinksDieWithComment`.
- [ ] An archived `message_tag` cannot be linked. Today it can. `atlas/message-tags` shows it (probe "Link an archived tag").

## 10. Read receipts

`atlas/read-receipts` models one chat message, one notification and the friendship, and checks them against the database (`pnpm atlas run read-receipts`). Its findings are in [the question list](state-machine-questions.md#10-read-receipts).

**Chat messages.** `chat_message.read_at`: null (unread) → a timestamp (read). `markChatRead` (`src/features/social/hooks.ts`). `chats.$friendUid.tsx` marks each message once, tracked in `markedAsReadRef`.

**Notifications.** `notification.read_at`: unread → read, one way in the client, optimistic with rollback (`src/features/notifications/hooks.ts`). Only security-definer triggers insert notifications.

**Ideal.**

- [x] Only security-definer triggers create notifications.
- [ ] A recipient can only mark a message read. Today the chat UPDATE policy checks only `recipient_uid`, so the recipient can rewrite `content`, `message_type`, `phrase_id` and even `sender_uid`, and can clear or backdate `read_at`. `atlas/read-receipts` shows it (`UnreadMessageB`, column probes).
- [ ] A notification update can only mark it read. Today the policy pins no columns. `atlas/read-receipts` shows it (`UnreadNoticeB`, column probes).
- [ ] A failed read receipt is retried. Today, after a rollback, `markedAsReadRef` blocks a retry until the page remounts.

## 11. Auth and identity

**States.** A union in `src/lib/use-auth.ts`: `AuthNotLoaded | AuthNotLoggedIn | AuthLoggedIn`. In practice there are four states: loading, visitor (no session), guest (`isAnonymous`), account (`hasAccount`). `connectionError` can overlay any of them.

**Phases.** Described in `src/lib/collections/local-cache.ts` and implemented in `src/lib/auth-lifecycle.ts`:

1. Bootstrap: `registerPersistedMirrorsAtBootstrap`, called from `main.tsx`.
2. Identity change: `clearAllUserDataOnIdentityChange`. Sign-out does a hard reload to `/`. A login or a switch only removes the `['user']` queries.
3. Load: `loadAllTheRequiredUserDataAfterNewLogin`, from the `_user` and `coach` route loaders.

`src/components/auth-context.tsx` drives the transitions. The first auth event counts as the initial one. An identity change is a change of user id. `isLoaded` only ever goes from false to true.

**Guards.**

- `useRequireAuth` (`src/hooks/use-require-auth.ts`): account → run the action; guest → `?signup=<reason>`; visitor → a toast and `/login?redirectedFrom=…`. While `isLoaded` is false, it treats the user as a visitor.
- `RequireAuth` (`src/components/require-auth.tsx`) with `allowAnonymous`.
- `getting-started` `beforeLoad`: guest → `/signup`, visitor → `/login`.

**Not modelled.** The four states and the phases live in the browser. The database side is in triggers on `auth.users`: `on_auth_user_created`, `on_auth_user_confirmed` and `on_anonymous_user_created` call `handle_new_user`, and `on_auth_user_confirmed_claim_username` calls `claim_guest_username`. These fire inside the auth service (GoTrue), which the atlas's database does not run, and the atlas acts only as `authenticated`, so it cannot sign anyone up or confirm an email. Not tried. `atlas/onboarding` starts from the row `handle_new_user` writes, and its sign-up step only switches the actor's `is_anonymous` claim.

**Ideal.**

- [ ] "Loaded" means the first auth event has arrived. Today, if `pingSupabase` fails, it sets `isLoaded` to true, possibly before the first auth event. For a moment the app reads "loaded, not logged in" with a stored session, and a guard can redirect.
- [ ] A guest who becomes an account can always claim their username. Today the uid stays the same, so no identity change fires, and `claimGuestUsername` sets its `claimedFor` latch before it checks `is_anonymous`. A call during the guest phase blocks the claim for the rest of the page's life. It works today because the email link opens a new page.
- [ ] A switch from one user to another clears everything the first user left. Today a switch without a sign-out clears only the `['user']` queries. The in-memory collections, the chat store and the localStorage keys from §3 and §13 stay.
- [ ] The auth state is one value. Today `isAuth`, `isAnonymous` and `hasAccount` are three booleans, so the types allow combinations that cannot happen.

## 12. Guest signup

**Dialog.** URL-driven: `?signup=learn|public|coach` (`src/components/guest-signup/reasons.ts`, read in `__root.tsx`). It opens only when the user is a guest.

**Form.** form → pending → sent (`guest-signup-form.tsx`, from `convert.isSuccess`). "Waiting for the email link" exists only in mutation memory, so a reload shows the form again.

**Account signup** (`src/routes/_auth/signup.tsx`): form → sent, or "already registered" → sign in → `/learn`.

**Not modelled.** The dialog and the form live in the browser: the dialog in the URL's search params, the form's state in mutation memory. Turning a guest into an account is a GoTrue call (`supabase.auth.updateUser`), and the email confirmation is an update to `auth.users` that fires `claim_guest_username` (§11). The atlas cannot act on either. Not tried.

**Ideal.**

- [ ] Each path navigates once. Today, on the "already registered" path, `hasAccount` turning true also renders `<Navigate to="/getting-started">`, so two navigations can race.
- [ ] The `signup` search param leaves the URL when the dialog does not open. Today it stays.

## 13. Onboarding and intros

`atlas/onboarding` models the profile flag, and checks it against the database (`pnpm atlas run onboarding`). Its findings and open questions are in [the question list](state-machine-questions.md#13-onboarding-and-intros).

**Profile onboarding.** `user_profile.flags['needs-onboarding']`, set to true by `handle_new_user`. true → false from the getting-started submit (`src/routes/_user/getting-started.tsx`) or from dismissing the nudge (`src/components/navs/onboarding-nudge.tsx`).

**Intros.** `IntroStatus = unseen | seen | affirmed` (`src/hooks/use-intro-seen.ts`), in localStorage as `sunlo-intro-<key>`. `handleClose`: unseen → seen. `handleAffirm`: any → affirmed. `reset` removes the key.

**Not modelled: the intros.** Intro status lives in localStorage, in the browser, so the atlas has nothing to act on. Not tried. It is a state domain outside the database, so it is a candidate for a redesign that handles it once, not reactively. The profile flag is in `user_profile` and is modelled.

**Ideal.**

- [ ] Getting started navigates once, after the flag write persists. Today the optimistic write re-renders `<Navigate to={nextPage}>` first. If the write rolls back, the user is on `/welcome` with a profile that still needs onboarding, and `onSubmit` navigates a second time.
- [ ] Decide whether a user can set the onboarding flag back to true. Today nothing guards it.
- [ ] Decide whether an account that has not finished onboarding may use the rest of the app. Today only the sidebar nudge (`onboarding-nudge.tsx`) and `/getting-started` read `flags['needs-onboarding']`, and the nudge can be dismissed. No policy, trigger or function in `base.sql` reads the flag.
- [ ] `reset()` re-renders the intro. Today the status is read from localStorage on every render, not from React state.
- [ ] A user affirms the community norms wherever the app requires it. Today an intro with `requireAffirmation` that is already `seen` never opens by itself again (`src/routes/_user/welcome.tsx`), so the norms are enforced only on `/welcome`.
- [ ] Each user has their own intro status. Today the keys are not scoped to a user and are never cleared.

## 14. Coach

Read `src/features/coach/docs.md` with this section.

**Conversation.** One Flue Durable Object per conversation, with id = uid (`coachConversationId` in `src/features/coach/protocol.ts`). The turn loop in `.flue/agents/coach.ts` runs model ↔ tools until the model stops, or until `suggest_replies` returns `terminate: true`. Guards in `worker/coach-access.ts`: a session, the caller's own conversation, a body of at most 16000 bytes, and a rate limit. Durability: 3 attempts, 120 s timeout.

**Page state** (`useCoach` in `src/features/coach/hooks.ts`).

- `ready = !uid || agent.historyReady`; `started = messages.length > 0`; `busy` while `agent.status` is `submitted` or `streaming`; `guest.joining` during the anonymous sign-in.
- `send`: compose → `sendMessage` → `clearNotes` → wait → history → page actions → deal cards into the deck → navigate.

**Notes** (`src/features/coach/store.ts`, keyed by `<uid or visitor>:<lang>`): `startNote` (busy) → `settleNote` → sent with the next message → `clearNotes`.

**Card flights** (`src/features/coach/deal.ts`): queued → flying → landed. A flight lands on `land`, on `landAll` when the stack unmounts, on a timeout, or on `ground` after an error.

**Deck stage** (`deck-stack.tsx`): `building | ready | active | hungry`, derived each render.

**Not modelled.** The conversation lives in a Flue Durable Object in the Worker. The page state, the notes and the card flights live in browser memory. None of it is in Postgres, so the atlas has nothing to act on. Not tried. The page state is a state domain outside the database, so it is a candidate for a redesign that handles it once, not reactively.

**Ideal.**

- [x] Only a signed-in caller reaches their own conversation, within the size and rate limits. `worker/coach-access.ts`.
- [ ] One turn runs at a time, through its page actions. Today `busy` is false during the steps after the stream (wait, history, dealing cards), and `send` has no guard of its own, so a second message can start while the first turn still applies its page actions.
- [ ] Sending keeps the view the learner picked. Today `clearNotes` also resets `activeViewId`.
- [ ] A visitor's page state carries over when they become a guest. Today the store key changes, and the state is left behind.
- [ ] Decide whether the deck stage can return to `building` or `ready`. Today, once any review exists, it cannot.
- [ ] The tools work for every delivery the agent receives. Today `page()` in `coach.ts` throws for a delivery that is not a user message with a context line, so the tools fail and the model sees the error.

## 15. Chat prototype

`src/features/chat/store.ts`, zustand, in memory, per language. Read `src/features/chat/docs.md` with this section.

A turn's `results` is `null` while pending and an array when done. The cart and the selection change through `toggleResult`, `removeFromCart` and `clearCart`. `useChatSearch` builds `excludePids` from the `turns` it captured at render.

**Not modelled.** The store lives in browser memory and is not persisted. The atlas acts only on database rows. Not tried.

**Ideal.**

- [x] The selection stays a subset of the cart. `toggleResult`, `removeFromCart` and `clearCart`.
- [ ] A failed turn reads differently from a turn with no results. Today `failTurn` sets `[]`.
- [ ] Decide whether `resetConversation` clears `dismissedSuggestionsByLang` and `inputByLang`. Today it leaves them.
- [ ] `useChatSearch` excludes the cart, as `docs.md` describes. Today it excludes phrases already shown.

## 16. Realtime channels

`bindRows` (`src/lib/collections/realtime.ts`) and the channels built on it: `useUserRealtime`, the social and notification channels, and the per-thread channels for requests, playlists and phrases.

**States.** Each channel is mounted or not, keyed on the user id or the entity id. Supabase channels go through `SUBSCRIBED`, `CHANNEL_ERROR`, `TIMED_OUT` and `CLOSED`, but no call to `.subscribe()` passes a status callback, so the app does not track those states.

**Not modelled.** Each channel's status lives in the browser's Supabase client, and the frames come from the Realtime service, which the atlas's database does not run. The atlas can write the rows that cause frames, but it cannot see a frame, a disconnect or a reconnect. Not tried.

**Ideal.**

- [ ] The app tracks each channel's status. Today no call to `.subscribe()` passes a status callback.
- [ ] A reconnect catches up. Today frames sent during a disconnect stay missing until a reload.
- [ ] A frame that arrives before its collection is ready is kept. Today it is dropped (`realtime.ts`, `synced-row.ts`).
- [ ] A late frame cannot overwrite a newer row. Today `writeSyncedRows` has no ordering guard.

## 17. Smaller machines

- **Request thread dialogs.** `mode ∈ reply | edit | comment | search`, plus `focus` and `attaching`, in the search params of `$lang.requests.$id.tsx`. `CommentDialog` and `ReplyDialog` derive their modes from them. While the comment being edited loads, an edit of a reply opens `CommentDialog` first and then switches to `ReplyDialog`.
- **Spreadsheet import.** `paste → map`, back to `paste`, reset on close or import (`src/components/spreadsheet-import-dialog.tsx`). Import needs one phrase column, at least one translation column, and a language on each translation column.
- **Photo extractor.** idle / pending / error / success, from the mutation (`src/components/phrases/photo-phrase-extractor.tsx`).
- **Bulk add.** An `isSubmitting` guard, then deck setup, then one batch write (`$lang.bulk-add.tsx`).
- **Friend action.** idle → pending → last action or error (`useFriendRequestAction`). The action shows at once; the result lives only in the component.
- **Collection transactions.** Optimistic → persisted, or rolled back. The review session row is awaited before navigation. See `docs/mutations.md`.
- **Bury siblings.** An ordered rule chain, not a machine (`src/features/review/bury-siblings.ts`). The code numbers the rules 0–3, and `src/features/review/docs.md` numbers them 1–4.
- **Search corpus freshness.** The trigger `skip_stale_corpus_upsert` drops an update whose `vectorized_at` is older than the stored one, so `vectorized_at` only moves forward.

**Not modelled.** The dialog modes, the import steps, the mutation states and the friend action live in the browser: search params, component state and mutation memory. Bury siblings is a rule chain in code, with no stored state. Search corpus freshness is in the database, but only the `corpus_writer` role writes `search_corpus`, and the atlas acts only as `authenticated`. It was checked by hand in psql for PR #912: a signed-in user cannot write the table; as `corpus_writer`, an update with an older `vectorized_at` is dropped and one with an equal `vectorized_at` overwrites; the role has no delete grant.

**Ideal.**

- [x] `vectorized_at` only moves forward. `skip_stale_corpus_upsert`.
- [ ] An edit of a reply opens `ReplyDialog` directly. Today it opens `CommentDialog` while the comment loads.
- [ ] The code and `src/features/review/docs.md` number the bury-siblings rules the same way. Today the code uses 0–3 and the doc uses 1–4.

## 18. Worker pipelines

- **Photo extraction** (`POST /api/extract-phrase`, `worker/extract-phrase.ts`). One request with no saved state: rate limit (429) → validation (400) → model → cleaned output, or 502.
- **Semantic search** (`worker/search.ts`). An anchor query goes straight to `search_by_anchors`. A text query tries an exact match in `search_corpus`, then a live bge-m3 embedding, then trigram anchors if the embedding fails. Text that is too short after normalizing returns `[]`.
- **Corpus embedding.** The `embed-corpus-row` Edge Function does nothing until `corpus_writer` has a password and `CORPUS_WRITER_DB_URL` is set (`supabase/functions/embed-corpus-row/README.md`).

**Not modelled.** Photo extraction and semantic search are Worker requests that store no state between calls. Corpus rows are written by the `embed-corpus-row` Edge Function as `corpus_writer`, not by a user, so the atlas cannot act there (§17). The open item depends on that function and the backfill script, not on a policy a user can reach. Not tried.

**Ideal.**

- [x] Photo extraction is rate-limited and validates its input. `worker/extract-phrase.ts`.
- [ ] Every corpus row gets an embedding. Today rows written before the embedder is set up get none until `scripts/backfill-search-corpus.ts --skip-existing` runs, and direct database edits without a PostgREST header skip the embedder.

## 19. Release and preview process

**A change on its way to production.** Described in `docs/deployment.md` and `.claude/skills/sunlo-ship/SKILL.md`:

1. A feature branch, named `<kind>/<topic>`, opens a PR into `main`, or into a collecting branch named `develop/<topic>`.
2. CI and the previews run on the PR.
3. The feature branch is squash-merged. A collecting branch lands on `main` later, by a rebase or a merge commit, never a squash.
4. A merge to `main` deploys: Workers Builds deploys the app, and the Supabase integration applies new migrations. The two finish a few seconds apart, so the app and the schema can be one version apart for that time.

**A release** is a version bump and a `CHANGELOG.md` entry in one PR, then a `v<version>` tag (`.claude/skills/sunlo-release-manager/SKILL.md`). It gates nothing, because every merged PR is already in production.

**PR preview** (`.github/workflows/cloudflare.yaml`, `scripts/cf-preview.sh`):

1. A PR is opened or updated.
2. The workflow waits up to 900 s for the `Supabase Preview` check.
3. `success` uses the branch's database, and `skipped` uses production's. Any other result makes no preview.
4. Build, bundle check, `wrangler preview`, then a PR comment with the URL.

**Not modelled.** The state lives in GitHub, Cloudflare Workers Builds and Supabase branching. It is a process, not database rows, so the atlas has nothing to act on. Not tried.

**Ideal.**

- [ ] Each kind of branch lands with its own merge method. Today GitHub cannot require squash for one kind and rebase for the other, so a person chooses.
- [ ] Every collecting branch gets CI. Today a collecting branch whose name the CI globs do not match gets none.
- [ ] A non-additive migration goes through a collecting branch. Today nothing checks this.
- [ ] A preview is torn down when its PR closes. Today the workflow has no `closed` trigger.
- [ ] Each branch gets its own preview. Today preview names are cut to 40 characters, so two branches with the same prefix share one.
- [ ] A failed or timed-out Supabase branch is reported on the PR. Today it leaves no comment.

## 20. Patterns that recur

These patterns explain most of the unchecked items above. Fixing a pattern once can tick boxes in several sections.

- **Owner UPDATE policies that pin no columns.** `phrase_request`, `phrase_playlist`, `request_comment`, `chat_message`, `notification`, `user_review_session` and `user_card_review`. A transition meant to change one flag can also rewrite content, counts, foreign keys or `created_at`. The fix is a WITH CHECK, or a trigger in the style of `guard_soft_delete_only`.
- **Hard DELETE policies beside soft delete.** `phrase_playlist`, `request_comment`, the three upvote tables, and the four link tables.
- **A deleted or archived parent blocks no child writes.** Deleted requests, playlists and comments, archived phrases and archived decks all still accept children.
- **One machine split across stores.** The review stage (§2, §3) and card status per direction (§4) each keep one concept in several places that can disagree.
- **localStorage not scoped to a user.** `sunlo-review:*` and `sunlo-intro-*`.
- **Navigation before the write persists.** Getting-started and the "already registered" signup path navigate on the optimistic state.
