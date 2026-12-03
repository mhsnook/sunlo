# State machines

This is a catalogue of the state machines in Sunlo, the explicit ones and the implicit ones. For each machine it lists the states, the transitions with the code that causes them, the guards, and where the state is stored. Each machine ends with its known gaps: transitions that the code allows but probably should not, and states that can get stuck. The gaps were found by reading the code on 2026-11-29, not by running it, so check one before you fix it.

The admin crew has its own catalogue in `apps/admin/docs/state-machines.md`.

References name a file and a symbol rather than a line, because lines move. `base.sql` means `supabase/schemas/base.sql`.

## Contents

1. [Friendship](#1-friendship)
2. [Review session stage](#2-review-session-stage)
3. [Review cursor](#3-review-cursor)
4. [Card status](#4-card-status)
5. [Deck lifecycle](#5-deck-lifecycle)
6. [Phrase draft and archive](#6-phrase-draft-and-archive)
7. [Translation archive](#7-translation-archive)
8. [Soft delete: requests, playlists, comments](#8-soft-delete-requests-playlists-comments)
9. [Upvotes, links and tags](#9-upvotes-links-and-tags)
10. [Read receipts](#10-read-receipts)
11. [Auth and identity](#11-auth-and-identity)
12. [Guest signup](#12-guest-signup)
13. [Onboarding and intros](#13-onboarding-and-intros)
14. [Coach](#14-coach)
15. [Chat prototype](#15-chat-prototype)
16. [Realtime channels](#16-realtime-channels)
17. [Smaller machines](#17-smaller-machines)
18. [Worker pipelines](#18-worker-pipelines)
19. [Release and preview process](#19-release-and-preview-process)
20. [Patterns that recur](#20-patterns-that-recur)

---

## 1. Friendship

The only machine with a real transition validator in the database.

**Storage.** An append-only log, `friend_request_action`, with actions from the enum `friend_request_response` (`invite`, `accept`, `decline`, `cancel`, `remove`). Clients cannot update or delete rows. The view `friend_summary` folds the newest action per `(uid_less, uid_more)` pair into a status. The client repeats the fold in `src/features/social/friend-summary-fold.ts` (`STATUS_AFTER_ACTION` in `src/features/social/schemas.ts`).

```mermaid
stateDiagram-v2
	[*] --> unconnected
	unconnected --> pending_by_me: invite
	pending_by_me --> unconnected: cancel (by me)
	pending_by_me --> friends: accept (by them)
	pending_by_me --> unconnected: decline (by them)
	pending_by_them --> friends: accept, or invite (rewritten to accept)
	pending_by_them --> unconnected: decline
	friends --> unconnected: remove (either side)
```

`pending_by_me` and `pending_by_them` are one state, `pending`, seen from the two sides. `most_recent_uid_by` gives the direction.

**Guards.** The BEFORE INSERT trigger `validate_friend_request_action` (base.sql) raises on every transition outside the diagram. An `invite` into a pending request from the other side is rewritten to `accept`. RLS on insert requires `uid_by = auth.uid()` and that the caller is one side of the pair.

**Client.** `src/features/social/friendship.ts` holds the same rules as pure functions: `friendState` reads a summary into `unknown`, `unconnected`, `pending` (with `invitedBy`) or `friends`; `allowedActions` lists what each state offers; `storedAction` returns what the trigger would store, or its refusal. `friendship.test.ts` lists every state and action, so a change to the trigger needs the same change there. `useFriendRequestAction` (`src/features/social/hooks.ts`) returns the `state`, checks `storedAction` before it inserts, sorts the two uids, and inserts without an optimistic write. The buttons in `-relationship-actions.tsx`, `profile-with-relationship.tsx` and `accept-invite.tsx` all render from that `state`.

**Unknown.** The client has one state the server does not: `unknown`, while its copy of the log has not loaded. An empty copy then reads the same as "no history", so `friendState` returns `unknown` until the `friendSummaries` query is ready. `unknown` offers no actions, and the three components show a loader.

**Spec.** `docs/specs/friendship.tla` models the trigger, the lock, and two clients whose copies of the log lag behind the server and receive rows in any order. `pnpm check:tla` runs TLC on it (Java 11 or later):

- With the lock, every reachable state keeps the log valid, the client never acts from `unknown`, a refusal only follows a client that was behind, and every client catches up once the actions stop.
- Without the lock, TLC must find the race where two concurrent invites both store `invite`. The check fails if the model stops showing it.
- TLC prints the rule table to `docs/specs/friendship.table.json`, and `friendship.test.ts` checks `friendship.ts` against it. Nothing checks the SQL trigger against the spec yet.

**Terminal states.** None. A pair that is `unconnected` can always invite again.

**Ordering.** The trigger takes a per-pair advisory lock before it reads the current state, so it checks concurrent actions one after the other. It stamps `created_at` with `clock_timestamp()`, whatever the client sent. The view breaks a tie in `created_at` by `id`, as the client fold does. Two `NOT VALID` check constraints keep each new row on its canonical pair key (`uid_less < uid_more`), with `uid_by` and `uid_for` as its two members.

**Known gaps.**

- Rows written before `20261201120000_guard_friend_request_actions.sql` are not checked against the pair-key constraints until someone runs `validate constraint`. A reversed pair among them is a second pair key with its own history.
- `remove` leaves existing `chat_message` rows readable. Only new messages check `are_friends`.
- `profile-with-relationship.tsx` has no remove action for `friends`, unlike `-relationship-actions.tsx`. This looks deliberate for a compact row.

## 2. Review session stage

The largest machine in the app. Its state is spread over four places: the milestone log, the inferred stage, the review cursor (§3), and the `stage` column on each review row. Read `src/features/review/docs.md` with this section.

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

**Known gaps.**

- The inferred stage never yields 2 or 3. If the `session_started` insert fails, or has not synced to another device, an all-reviewed session with Again cards skips the stage 3 offer.
- If an optimistic stage-5 milestone rolls back, the stage drops below 5 and the effect fires again. Nothing backs off.
- In stage 2, "Skip for today" walks to the end. Variant `a` needs stage < 2, so with no Again cards the effect completes the session while cards stay unreviewed.
- A failed Start throws from `onSettled` with no toast, and `sessionJustCreatedRef` stays true for that mount.
- The database does not enforce the order of milestones: `session_completed` can come first, the stage can go backwards, and reviews can be inserted into a completed session.
- `user_review_session` has an owner UPDATE policy with no WITH CHECK, so the manifest can be rewritten.
- The owner can update `stage`, `score` and `phrase_id` on a review row.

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

**Known gaps.**

- The keys are not scoped to a user, and nothing removes them: neither `clearPersistedUserData` nor `resetUiPrefs`. A second user on the same device, day and language inherits the first user's cursor.
- `dayString` is fixed at mount (`useState(todayString)` in `$lang.review.tsx`), but `active-review-callout.tsx` reads `todayString()` live. The two disagree across the 4am cutoff.
- `gotoNext` and `gotoPrevious` have no bounds checks. The UI disables the buttons instead.
- Because `init` runs only once, `ContinueReview` passes an index that `init` ignores. The re-seed in `/go` hides this.

## 4. Card status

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

**Known gaps.**

- `status` is nullable. A null status drops out of the stats without being a defined state.
- The two directions can get different statuses. `addPhrasesToDeck` gives a new reverse card `active` while the forward card is `learned`, against the rule checked in `src/features/deck/hooks.ts` that siblings share status.
- The heart turns `learned` into `active`, which may undo "learned" without the learner meaning to.
- The review context menu skips the `count_learners` adjustment and the same-status no-op.
- The owner can update `direction` on a card, which the review FK then blocks or orphans. `phrase.only_reverse` is not enforced against forward cards.

## 5. Deck lifecycle

**Storage.** `user_deck.archived`. The client sees three states: no deck, active, archived.

**Transitions.**

- none → active: `ensureDeck` (`src/features/deck/mutations.ts`), and copies of the same logic in `$lang.phrases.new.tsx`, `$lang.bulk-add.tsx` and `StartLearningDialog`.
- active ↔ archived: `src/routes/_user/learn/-archive-deck-button.tsx`.
- archived → active: adding a card through `ensureDeck`.

**Known gaps.**

- `src/components/phrases/inline-phrase-creator.tsx` treats an archived deck as `hasDeck`, so it adds cards to a deck the learner cannot see.
- The database accepts cards, reviews and sessions in an archived deck.
- `meta_language.learners` counts archived decks.
- The create-or-unarchive logic exists in four places.

## 6. Phrase draft and archive

Two independent flags on `phrase`.

**Draft.** `draft = true` → `draft = false` through the RPC `confirm_draft_phrase`. The RPC refuses anonymous callers and archived phrases, and requires an admin or a caller with the phrase's language at `fluent`. Client: `src/features/phrases/mutations.ts`.

**Archive.** Live ↔ archived, admin only (`src/components/cards/admin-archive-phrase.tsx`). An archived phrase is visible only to admins, and it leaves `feed_activities`, `search_text_index` and `search_by_query`. Triggers re-embed the phrase and refresh the text index when `archived` changes.

**Known gaps.**

- The client chooses `draft` on insert, and the INSERT policy does not constrain it, so a phrase can skip confirmation.
- `confirm_draft_phrase` does not check `draft = true`.
- An admin can set `draft` back to true.
- Archiving does not cascade: cards, playlist links, comment links and translations stay, and `phrase_stats` still counts learners.
- An anonymous user can set a language to `fluent`. After the user registers, that self-declared fluency gives confirm rights at once.

## 7. Translation archive

**Storage.** `phrase_translation.archived`. Live ↔ archived, by the owner or an admin (`src/components/card-pieces/add-translations.tsx`). An archived translation is visible only to its owner and admins.

**Known gaps.**

- The owner can unarchive a translation that an admin archived. Nothing records who archived it.
- The owner UPDATE policy also lets the owner change `phrase_id` and `lang`.

## 8. Soft delete: requests, playlists, comments

All three use a boolean `deleted`. No table has `deleted_at`.

The old phrase-request lifecycle (`pending`, `fulfilled`, `cancelled`) was dropped from the database. `PhraseRequestStatusEnumSchema` in `src/features/requests/schemas.ts` is still exported, but nothing uses it.

| Table             | Owner                   | Admin            | Hard delete         | Notes                                                                                |
| ----------------- | ----------------------- | ---------------- | ------------------- | ------------------------------------------------------------------------------------ |
| `phrase_request`  | live → deleted, one way | both ways        | no policy           | Admin restore is in `$lang.requests.$id.lazy.tsx`.                                   |
| `phrase_playlist` | live → deleted, one way | no UPDATE policy | owner policy exists | The hard delete cascades links and upvotes.                                          |
| `request_comment` | live → removed          | —                | owner policy exists | Triggers blank `content` and soft-delete the comment's phrase links on false → true. |

A removed comment is a tombstone: it keeps its place in the thread with empty content.

**Known gaps.**

- The owner UPDATE policies do not pin columns. A requester can set `upvote_count`, and a commenter can move a comment to another request or parent.
- A commenter can set `deleted` back to false. The content stays blank and the links stay deleted.
- The blanking trigger fires only on false → true, so a later update can write new content onto a tombstone.
- A hard delete of a comment cascades to every reply, which defeats the tombstone.
- The hard DELETE policies on playlists and comments go against the soft-delete rule in `docs/database.md`.
- Comments and upvotes can still be added to a deleted request, and they send notifications.

## 9. Upvotes, links and tags

**Upvotes.** `phrase_request_upvote`, `phrase_playlist_upvote` and `comment_upvote`. States: none → upvoted ↔ not upvoted. The client toggles `deleted` (`upvote-request-button.tsx` and its siblings). The trigger `guard_soft_delete_only` allows only `deleted` to change. Count triggers keep `upvote_count` in step.

**Links and tags.** `comment_phrase_link`, `playlist_phrase_link`, `phrase_tag` and `message_tag_link`: live ↔ deleted. A partial unique index on live rows blocks a restore that would duplicate a live `phrase_tag` or `message_tag_link`.

**Known gaps.**

- Each toggle back on sends a new `request_upvoted` notification, with no de-duplication.
- Hard DELETE policies remain on the upvote tables and on all four link tables.
- `playlist_phrase_link` has no `guard_soft_delete_only`, so the owner can move a link to another phrase or playlist.
- `playlist_phrase_link` and `comment_phrase_link` have no partial unique index, so duplicate live links are possible.
- A comment link can be restored while its comment is a tombstone.
- An archived `message_tag` can still be linked.

## 10. Read receipts

**Chat messages.** `chat_message.read_at`: null (unread) → a timestamp (read). `markChatRead` (`src/features/social/hooks.ts`). `chats.$friendUid.tsx` marks each message once, tracked in `markedAsReadRef`.

**Notifications.** `notification.read_at`: unread → read, one way in the client, optimistic with rollback (`src/features/notifications/hooks.ts`). Only security-definer triggers insert notifications.

**Known gaps.**

- The chat UPDATE policy checks only `recipient_uid`. The recipient can rewrite `content`, `message_type`, `phrase_id` and even `sender_uid` on a received message, and can clear or backdate `read_at`.
- The notification UPDATE policy also pins no columns.
- After a rolled-back read update, `markedAsReadRef` blocks a retry until the page remounts.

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

**Known gaps.**

- If `pingSupabase` fails, it sets `isLoaded` to true, possibly before the first auth event. For a moment the app reads "loaded, not logged in" with a stored session, and a guard can redirect.
- A guest who becomes an account keeps the same uid, so no identity change fires. `claimGuestUsername` sets its `claimedFor` latch before it checks `is_anonymous`, so a call during the guest phase blocks the claim for the rest of the page's life. It works today because the email link opens a new page.
- A switch from user A to user B without a sign-out clears only the `['user']` queries. The in-memory collections, the chat store and the localStorage keys from §3 and §13 stay.
- `isAuth`, `isAnonymous` and `hasAccount` are three booleans for one state, so the types allow combinations that cannot happen.

## 12. Guest signup

**Dialog.** URL-driven: `?signup=learn|public|coach` (`src/components/guest-signup/reasons.ts`, read in `__root.tsx`). It opens only when the user is a guest.

**Form.** form → pending → sent (`guest-signup-form.tsx`, from `convert.isSuccess`). "Waiting for the email link" exists only in mutation memory, so a reload shows the form again.

**Account signup** (`src/routes/_auth/signup.tsx`): form → sent, or "already registered" → sign in → `/learn`.

**Known gaps.**

- On the "already registered" path, `hasAccount` turning true also renders `<Navigate to="/getting-started">`, so two navigations can race.
- The `signup` search param stays in the URL when the dialog does not open.

## 13. Onboarding and intros

**Profile onboarding.** `user_profile.flags['needs-onboarding']`, set to true by `handle_new_user`. true → false from the getting-started submit (`src/routes/_user/getting-started.tsx`) or from dismissing the nudge (`src/components/navs/onboarding-nudge.tsx`).

**Intros.** `IntroStatus = unseen | seen | affirmed` (`src/hooks/use-intro-seen.ts`), in localStorage as `sunlo-intro-<key>`. `handleClose`: unseen → seen. `handleAffirm`: any → affirmed. `reset` removes the key.

**Known gaps.**

- The optimistic flag write re-renders `<Navigate to={nextPage}>` before the write persists. If it rolls back, the user is on `/welcome` with a profile that still needs onboarding, and `onSubmit` navigates a second time.
- Nothing guards the flag, so a user can set it back to true.
- The intro status is read from localStorage on every render, not from React state, so `reset()` does not re-render.
- An intro with `requireAffirmation` that is already `seen` never opens by itself again (`src/routes/_user/welcome.tsx`). The community norms are enforced only on `/welcome`.
- The intro keys are not scoped to a user and are never cleared.

## 14. Coach

Read `src/features/coach/docs.md` with this section.

**Conversation.** One Flue Durable Object per conversation, with id = uid (`coachConversationId` in `src/features/coach/protocol.ts`). The turn loop in `.flue/agents/coach.ts` runs model ↔ tools until the model stops, or until `suggest_replies` returns `terminate: true`. Guards in `worker/coach-access.ts`: a session, the caller's own conversation, a body of at most 16000 bytes, and a rate limit. Durability: 3 attempts, 120 s timeout.

**Page state** (`useCoach` in `src/features/coach/hooks.ts`).

- `ready = !uid || agent.historyReady`; `started = messages.length > 0`; `busy` while `agent.status` is `submitted` or `streaming`; `guest.joining` during the anonymous sign-in.
- `send`: compose → `sendMessage` → `clearNotes` → wait → history → page actions → deal cards into the deck → navigate.

**Notes** (`src/features/coach/store.ts`, keyed by `<uid or visitor>:<lang>`): `startNote` (busy) → `settleNote` → sent with the next message → `clearNotes`.

**Card flights** (`src/features/coach/deal.ts`): queued → flying → landed. A flight lands on `land`, on `landAll` when the stack unmounts, on a timeout, or on `ground` after an error.

**Deck stage** (`deck-stack.tsx`): `building | ready | active | hungry`, derived each render.

**Known gaps.**

- `busy` is false during the steps after the stream (wait, history, dealing cards), and `send` has no guard of its own, so a second message can start while the first turn still applies its page actions.
- `clearNotes` also resets `activeViewId`, so each send drops the view the learner picked.
- When a visitor becomes a guest, the store key changes and the visitor's page state is left behind.
- Once any review exists, the deck stage can no longer be `building` or `ready`.
- `page()` in `coach.ts` throws for a delivery that is not a user message with a context line. The tools then fail and the model sees the error.

## 15. Chat prototype

`src/features/chat/store.ts`, zustand, in memory, per language. Read `src/features/chat/docs.md` with this section.

- A turn's `results` is `null` while pending and an array when done. `failTurn` sets `[]`, so a failed turn looks the same as a turn with no results.
- The selection stays a subset of the cart through `toggleResult`, `removeFromCart` and `clearCart`.
- `resetConversation` leaves `dismissedSuggestionsByLang` and `inputByLang`.
- `useChatSearch` builds `excludePids` from the `turns` it captured at render, and it excludes phrases already shown, not the cart that `docs.md` describes.

## 16. Realtime channels

`bindRows` (`src/lib/collections/realtime.ts`) and the channels built on it: `useUserRealtime`, the social and notification channels, and the per-thread channels for requests, playlists and phrases.

**States.** Each channel is mounted or not, keyed on the user id or the entity id. Supabase channels go through `SUBSCRIBED`, `CHANNEL_ERROR`, `TIMED_OUT` and `CLOSED`, but no call to `.subscribe()` passes a status callback, so the app does not track those states.

**Known gaps.**

- Nothing catches up after a reconnect, so frames sent during a disconnect stay missing until a reload.
- A frame that arrives before its collection is ready is dropped (`realtime.ts`, `synced-row.ts`).
- `writeSyncedRows` has no ordering guard, so a late UPDATE frame can overwrite a newer row.

## 17. Smaller machines

- **Request thread dialogs.** `mode ∈ reply | edit | comment | search`, plus `focus` and `attaching`, in the search params of `$lang.requests.$id.tsx`. `CommentDialog` and `ReplyDialog` derive their modes from them. While the comment being edited loads, an edit of a reply opens `CommentDialog` first and then switches to `ReplyDialog`.
- **Spreadsheet import.** `paste → map`, back to `paste`, reset on close or import (`src/components/spreadsheet-import-dialog.tsx`). Import needs one phrase column, at least one translation column, and a language on each translation column.
- **Photo extractor.** idle / pending / error / success, from the mutation (`src/components/phrases/photo-phrase-extractor.tsx`).
- **Bulk add.** An `isSubmitting` guard, then deck setup, then one batch write (`$lang.bulk-add.tsx`).
- **Friend action.** idle → pending → last action or error (`useFriendRequestAction`). The result lives only in the component.
- **Collection transactions.** Optimistic → persisted, or rolled back. Friend requests are not optimistic, and the review session row is awaited before navigation. See `docs/mutations.md`.
- **Bury siblings.** An ordered rule chain, not a machine (`src/features/review/bury-siblings.ts`). The code numbers the rules 0–3, and `src/features/review/docs.md` numbers them 1–4.
- **Search corpus freshness.** The trigger `skip_stale_corpus_upsert` drops an update whose `vectorized_at` is older than the stored one, so `vectorized_at` only moves forward.

## 18. Worker pipelines

- **Photo extraction** (`POST /api/extract-phrase`, `worker/extract-phrase.ts`). One request with no saved state: rate limit (429) → validation (400) → model → cleaned output, or 502.
- **Semantic search** (`worker/search.ts`). An anchor query goes straight to `search_by_anchors`. A text query tries an exact match in `search_corpus`, then a live bge-m3 embedding, then trigram anchors if the embedding fails. Text that is too short after normalizing returns `[]`.
- **Corpus embedding.** The `embed-corpus-row` Edge Function does nothing until `corpus_writer` has a password and `CORPUS_WRITER_DB_URL` is set (`docs/deployment.md`). Rows written before that get no embedding until `scripts/backfill-search-corpus.ts --skip-existing` runs. Direct database edits without a PostgREST header also skip the embedder.

## 19. Release and preview process

**A change on its way to production.** Described in `docs/deployment.md` and `.claude/skills/sunlo-ship/SKILL.md`:

1. A feature branch, named `<kind>/<topic>`, opens a PR into `main`, or into a collecting branch named `develop/<topic>`.
2. CI and the previews run on the PR.
3. The feature branch is squash-merged. A collecting branch lands on `main` later, by a rebase or a merge commit, never a squash.
4. A merge to `main` deploys: Workers Builds deploys the app, and the Supabase integration applies new migrations. The two finish a few seconds apart, so the app and the schema can be one version apart for that time.

**A release** is a version bump and a `CHANGELOG.md` entry in one PR, then a `v<version>` tag (`.claude/skills/sunlo-release-manager/SKILL.md`). It gates nothing, because every merged PR is already in production.

Known gaps: GitHub cannot require squash for one kind of branch and rebase for the other, so a person chooses the merge method. A collecting branch whose name the CI globs do not match gets no CI. Nothing checks that a non-additive migration went through a collecting branch.

**PR preview** (`.github/workflows/cloudflare.yaml`, `scripts/cf-preview.sh`):

1. A PR is opened or updated.
2. The workflow waits up to 900 s for the `Supabase Preview` check.
3. `success` uses the branch's database, and `skipped` uses production's. Any other result makes no preview.
4. Build, bundle check, `wrangler preview`, then a PR comment with the URL.

Known gaps: the workflow has no `closed` trigger, so previews are never torn down. Preview names are cut to 40 characters, so two branches with the same prefix share one preview. A failed or timed-out Supabase branch leaves no comment on the PR.

## 20. Patterns that recur

These patterns explain most of the gaps above.

- **Owner UPDATE policies that pin no columns.** `phrase_request`, `phrase_playlist`, `request_comment`, `chat_message`, `notification`, `user_review_session` and `user_card_review`. A transition meant to change one flag can also rewrite content, counts, foreign keys or `created_at`. The fix is a WITH CHECK, or a trigger in the style of `guard_soft_delete_only`.
- **Hard DELETE policies beside soft delete.** `phrase_playlist`, `request_comment`, the three upvote tables, and the four link tables.
- **A deleted or archived parent blocks no child writes.** Deleted requests, playlists and comments, archived phrases and archived decks all still accept children.
- **One machine split across stores.** The review stage (§2, §3) and card status per direction (§4) each keep one concept in several places that can disagree.
- **localStorage not scoped to a user.** `sunlo-review:*` and `sunlo-intro-*`.
- **Navigation before the write persists.** Getting-started and the "already registered" signup path navigate on the optimistic state.
