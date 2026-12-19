# State machines

This is a catalogue of the state machines in Sunlo, the explicit ones and the implicit ones. Each section describes a machine as it works now: its states, its transitions with the code that causes them, its guards, and where the state is stored.

Each section ends with **Ideal**, a checklist of how the machine should behave, so the catalogue doubles as a feature list:

- A checked item holds today. It names what holds it.
- An unchecked item is a known gap, or a decision not yet built. It says what happens today instead.
- An item that starts with "Decide" is an open question, not a known fault.
- An unchecked item that names a spec of today's machine in `atlas/` is broken today, and that spec's committed run shows it. One that names a `-refactored` spec is part of the intended design, and that spec models it.

The Ideal items follow two principles. The aim is a clean set of rules and guards, as simple as the features allow, even where that takes another table. A clean set is not always a small one. A rule goes in the database where it keeps the data itself from being wrong, or where it protects other people or shared content. What a screen allows is the app's decision, and the database does not back it up with a constraint.

The gaps were found by reading the code on 2026-11-29, not by running it, so check one before you fix it. When a change closes a gap, tick its box in the same PR.

The state atlas (`atlas/`, `packages/state-atlas/`) checks some machines against a plain Postgres with Sunlo's schema, acting as a signed-in user or a guest through the `authenticated` role. That database has no GoTrue, PostgREST or Realtime. A section whose state the atlas cannot reach has a **Not modelled** paragraph before its Ideal list: where the state lives, why the atlas cannot act on it, and what was tried.

Where a section has a redesign, `atlas/<feature>-refactored` holds the intended design, written from the owner's decisions on issue #914. It runs against the same database as today's spec, so every place its run disagrees with the database is a piece of the change still to build.

References name a file and a symbol rather than a line, because lines move. `base.sql` means `supabase/schemas/base.sql`.

## Removal

Every removable thing in Sunlo is one of three kinds, and each kind has one rule. The redesigns of the features leave removal out and point here. `atlas/public-content` and `atlas/links` each run their rule against every table of their kind, and `atlas/decks-refactored` holds the deck's.

**Public content**: requests, playlists, comments, phrases and translations. Other people see it and build on it.

| Who       | Removes   | Restores             |
| --------- | --------- | -------------------- |
| Its owner | their own | no                   |
| An admin  | any       | yes, an admin's undo |
| Others    | no        | no                   |

A row is removed with its flag (`deleted`, or `archived` on phrases and translations), never erased. A removed row takes nothing new: no comment, reply, phrase, translation, upvote, tag or confirmation. The owner cannot restore in the database too, not only in the app, so that an admin's removal sticks. The admin's undo was a "maybe", and it is modelled as allowed.

**Links**: a phrase on a comment, a phrase on a playlist, a tag on a phrase, a tag on a request's message, and an upvote on a request, a playlist or a comment.

| Who                  | Removes          |
| -------------------- | ---------------- |
| Whoever added it     | their own        |
| An admin             | any              |
| The playlist's owner | any phrase on it |
| Others               | no               |

Removing a link deletes the row and keeps no record, and it can be added again later. Nothing is linked to a removed row, but removing a row leaves its links where they are, so an admin's undo brings it back whole. Unvoting deletes the upvote row, and the count stored on the request, playlist or comment stays, kept in step by triggers. The creator of a request, playlist or comment has an implicit upvote that counts: no row is written for it, so a new one shows 1, and the creator does not vote or unvote their own. On a message, only an admin adds or removes a tag.

**Decks** are private. Their owner removes (archives) and restores them, and nobody else is involved (§5).

## Summary

| Machine                                                            | Now                                                    | Ideal                                                           | Enforced by                      |
| ------------------------------------------------------------------ | ------------------------------------------------------ | --------------------------------------------------------------- | -------------------------------- |
| [1. Friendship](#1-friendship)                                     | Each person's answer, and a status read from both      | Friends only with both people's consent                         | RLS, check constraints           |
| [2. Review session stage](#2-review-session-stage)                 | A milestone log, an inferred stage, and an effect      | A stage column on the session that only moves forward           | Nothing                          |
| [3. Review cursor](#3-review-cursor)                               | A persisted index per language and day                 | One cursor per user, inside the manifest                        | The UI disables buttons          |
| [4. Card status](#4-card-status)                                   | Any status to any other, per direction                 | One status per person and phrase, with the heart as control     | Nothing                          |
| [5. Deck lifecycle](#5-deck-lifecycle)                             | No deck, active, archived                              | A deck keeps its language, and an archived deck is not reviewed | Nothing                          |
| [6. Phrase draft and archive](#6-phrase-draft-and-archive)         | Two flags, and an RPC that confirms drafts             | A phrase cannot skip confirmation                               | RPC, RLS                         |
| [7. Translation archive](#7-translation-archive)                   | The owner or an admin toggles it                       | An admin's archive sticks                                       | RLS                              |
| [8. Soft delete](#8-soft-delete-requests-playlists-comments)       | A boolean `deleted`                                    | A removed thing is frozen, and nothing is hard-deleted          | RLS, triggers                    |
| [9. Upvotes, links and tags](#9-upvotes-links-and-tags)            | Live ↔ deleted                                         | A link or an upvote is there or not                             | Trigger and indexes, some tables |
| [10. Read receipts](#10-read-receipts)                             | Unread → read                                          | A recipient can only mark a row read, and only between friends  | RLS                              |
| [11. Auth and identity](#11-auth-and-identity)                     | Loading, visitor, guest, account                       | One state value, and a user switch clears everything            | Types, partly                    |
| [12. Guest signup](#12-guest-signup)                               | A dialog driven by the URL, and form → sent            | One navigation per path                                         | Nothing                          |
| [13. Onboarding and intros](#13-onboarding-and-intros)             | A profile flag, and intro status in localStorage       | Navigate after the write persists, and keep intros per user     | Nothing                          |
| [14. Coach](#14-coach)                                             | A Flue turn loop, and page state derived in `useCoach` | One turn at a time, through its page actions                    | Worker guards                    |
| [16. Realtime channels](#16-realtime-channels)                     | Mounted or not, with the channel status untracked      | Tracked status, catch-up after a reconnect, and ordered writes  | Nothing                          |
| [17. Smaller machines](#17-smaller-machines)                       | Dialog modes, imports, mutation states                 | Each dialog opens in its final mode                             | Varies                           |
| [18. Worker pipelines](#18-worker-pipelines)                       | Requests with no saved state, and an embedder          | Every corpus row gets an embedding                              | Rate limits, validation          |
| [19. Release and preview process](#19-release-and-preview-process) | Feature branch → squash merge → deploy                 | The merge method and the preview lifecycle are enforced         | CI, partly                       |

[20. Patterns that recur](#20-patterns-that-recur) groups the gaps by cause.

---

## 1. Friendship

Two answers, one from each person, and a status read from both. `atlas/friends` models this machine and checks it against the database (`pnpm atlas run friends`). `atlas/friends-refactored` models the intended design: friend requests work as they do today, and only friends message each other or send read receipts.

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
- [x] Only friends send each other messages. The `chat_message` insert policy calls `are_friends`.
- [ ] Removing a friend does not hide the messages the two already exchanged: both still see them. No read receipt is sent or stored while the two are not friends, and if they become friends again, opening the thread marks the messages then. Today the messages stay readable, but a read receipt is stored whatever the friendship's status. `atlas/friends-refactored` and `atlas/read-receipts-refactored`.
- [x] Removing a friend is offered on the friend's own page, not in friend search. The compact row in `profile-with-relationship.tsx`, which friend search shows, offers no remove.

## 2. Review session stage

The largest machine in the app. Its state is spread over four places: the milestone log, the inferred stage, the review cursor (§3), and the `stage` column on each review row. Read `src/features/review/docs.md` with this section.

`atlas/review-session` models the session row, the milestone log and the reviews of one card, and checks them against the database (`pnpm atlas run review-session`). `atlas/review-session-refactored` models the intended design: a stage column on the session row that only moves forward, one review per card per session, and the archived-deck wall (§5) in one place in the app. A session moves between devices one at a time: a learner can start on one device, close it, and carry on on another. Two devices in the same session at the same moment is not supported, so the model is one device.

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

- [ ] The current stage is a column on the session row, and the database lets it only move forward. Start writes it at 0, the preview of new cards. Milestones stay as a log of when each stage began, and nothing reads the stage from them, so every device reads the same stage. Today the stage is the newest milestone's, or inferred when there is none, and the inferred stage never yields 2 or 3. If the `session_started` insert fails, or has not synced to another device, an all-reviewed session with Again cards skips the stage 3 offer. `atlas/review-session-refactored`.
- [ ] A new milestone always carries a stage. Stage 0 is a real stage, so the app holds back the first milestone until the preview. Today the check on `user_review_milestone` allows a null stage. `atlas/review-session` shows it (`NullStageA`).
- [ ] A failed stage write cannot loop. Today, if an optimistic stage-5 milestone rolls back, the stage drops below 5 and the effect fires again. Nothing backs off.
- [ ] A session completes only when no card is left unreviewed or due again. Today, in stage 2, "Skip for today" walks to the end. Variant `a` needs stage < 2, so with no Again cards the effect completes the session while cards stay unreviewed. `atlas/review-session` shows it: `CompletesWhenDone` breaks in the spec.
- [ ] A failed Start shows an error and can be retried. Today it throws from `onSettled` with no toast, and `sessionJustCreatedRef` stays true for that mount.
- [ ] A completed session takes no new reviews. The app holds this. Today the screens stop it, and no test covers them. `atlas/review-session` shows the database reaching states that break `NoReviewAfterDone`.
- [ ] A card has one review row per session. A correction changes that row's score and recalculates its FSRS values from the original review's timing: it is not a new review. Again-round taps are kept apart from the review row, and only the first review affects the score. Today a correction below stage 3 updates the row, and from stage 3 every review inserts another row. `atlas/review-session-refactored`.
- [x] A session's manifest and day, and a review's stage and card, are the app's to change. The owner UPDATE policies on `user_review_session` and `user_card_review` allow it.
- [ ] A review takes its language from its card, and a session from its deck, not from a stored copy. Today both rows store `lang`, and the owner can change it. `atlas/review-session` shows it (probes); `atlas/review-session-refactored`.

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

`atlas/cards` models one phrase and A's two cards of it, and checks them against the database (`pnpm atlas run cards`). `atlas/cards-refactored` models the intended design: one status per person and phrase, the heart as the main control, and un-hearting that depends on the card's reviews.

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

- [ ] Every card has a defined status. Today `status` is nullable, and a null status drops out of the stats. `atlas/cards` shows it (`ClearStatusA`); `atlas/cards-refactored`.
- [ ] A person holds one status per phrase, not one per card, so the two directions cannot disagree and no rule has to keep them in step. The cards, one per direction, keep only what is theirs: the schedule and the reviews. Today each card has its own `status`, and `addPhrasesToDeck` gives a new reverse card `active` while the forward card is `learned`. `atlas/cards` shows the directions split (`SetForwardOnlyA`, and `ToggleOnlyReverseAdmin` followed by `addPhrasesToDeck`); `atlas/cards-refactored`.
- [ ] The heart is the main control. On a phrase with no card it adds the cards, and on a skipped or learned phrase it makes the phrase active again. A card with review history picks up from its schedule. Today the heart toggles `active` and `skipped`, and turns `learned` into `active`. `atlas/cards-refactored`.
- [ ] Un-hearting removes the phrase from the deck. A card with no reviews is deleted. For a card with reviews, the app warns that this removes the card from the deck, and the learner chooses "I'm not interested in this phrase", which marks it `skipped`, or "I already know this phrase", which marks it `learned`. Today un-hearting sets `skipped`. `atlas/cards-refactored`.
- [ ] Every status change goes through `updateCardsStatus`. Today the review context menu skips the `count_learners` adjustment and the same-status no-op.
- [ ] A card's direction is fixed, and matches the phrase. Today the owner can update `direction`, which the review FK then blocks or orphans, and `phrase.only_reverse` is not enforced against forward cards. `atlas/cards` shows both (`FlipDirectionA`, `AddForwardA`). It found no way to orphan reviews: the foreign key refuses a flip once a card has reviews. A card's `phrase_id` never changes either. `atlas/cards-refactored` holds both in the database.
- [ ] A card's language is its phrase's, set from the phrase on insert. It is stored on the card only to make joins easy. Today nothing ties `user_card.lang` to the phrase's language. `atlas/cards` shows it (probes); `atlas/cards-refactored`.

## 5. Deck lifecycle

`atlas/decks` models one deck, whether it holds cards and whether `language.learners` counts it, and checks them against the database (`pnpm atlas run decks`). `atlas/decks-refactored` models the intended design: a deck's language is fixed, and every way to add a card creates or restores the deck first.

**Derived.** `language.learners` (people with an active deck) and `language.phrases_to_learn` (phrases in the language). Triggers on `user_deck` and `phrase` recount the one language a deck insert, delete, archive or restore, or a phrase insert or delete, touches (`recount_language`). Nobody else writes them. The rows are on realtime, and `useLanguagesRealtime` streams them to every client on the `_user` layout, signed in or not.

**Storage.** `user_deck.archived`. The client sees three states: no deck, active, archived.

**Transitions.**

- none → active: `ensureDeck` (`src/features/deck/mutations.ts`), and copies of the same logic in `$lang.phrases.new.tsx`, `$lang.bulk-add.tsx` and `StartLearningDialog`.
- active ↔ archived: `src/routes/_user/learn/-archive-deck-button.tsx`.
- archived → active: adding a card through `ensureDeck`.

**Ideal.**

- [x] Adding a card to an archived deck unarchives it. `ensureDeck`.
- [ ] Every way to add a card treats an archived deck the same way. Today `src/components/phrases/inline-phrase-creator.tsx` treats an archived deck as `hasDeck`, so it adds cards to a deck the learner cannot see. `atlas/decks` models it (`AddPhraseInlineA`): the database accepts the cards, and the app's part was read from the code. In the intended design the inline creator goes through `ensureDeck` like the others. `atlas/decks-refactored`.
- [ ] Adding a phrase in a language the learner has no deck for asks first: start a deck, or add the phrase alone ("no, I'm just helping"). Today the inline creator adds the phrase alone without asking. `atlas/decks-refactored`.
- [ ] An archived deck is not reviewed. The review page shows a wall that offers to reactivate the deck: reactivate, reactivate and reset levels, or reactivate with a new intention. When the deck is reactivated, today's session carries on where it was. The wall is the app's: the database keeps accepting reviews and sessions in an archived deck, and nothing in it reacts to the archive. Browsing the language stays open to anyone. Today the review routes do not check for an archived deck. `atlas/review-session-refactored`.
- [x] `language.learners` counts only active decks. `atlas/decks` checks it (`CountsActiveDecks`), and its race starts two decks in one language at once.
- [ ] A deck's language is fixed. A deck is an intention tied to one language, so the database refuses a change of `user_deck.lang`. Today the owner can change it while the deck has no cards, and its review sessions follow through `on update cascade`. `atlas/decks` shows it (probe); `atlas/decks-refactored`.
- [ ] Decide whether moving a phrase to another language recounts both languages. Today it does not, and nothing in the app moves a phrase.
- [ ] The create-or-unarchive logic lives in one place. Today it exists in four.

## 6. Phrase draft and archive

Two independent flags on `phrase`.

`atlas/phrases` models one phrase, its two flags and who can confirm it, and checks them against the database (`pnpm atlas run phrases`). `atlas/phrases-refactored` models the intended design: only a draft can be confirmed, a guest may declare a language, and an admin can put a phrase back into draft.

**Draft.** `draft = true` → `draft = false` through the RPC `confirm_draft_phrase`. The RPC refuses anonymous callers and archived phrases, and requires an admin or a caller with the phrase's language at `fluent`. Client: `src/features/phrases/mutations.ts`.

**Archive.** Live ↔ archived, admin only (`src/components/cards/admin-archive-phrase.tsx`). An archived phrase is visible only to admins, and it leaves `feed_activities`, `search_text_index` and `search_by_query`. Triggers re-embed the phrase and refresh the text index when `archived` changes.

**Ideal.**

- [x] Only an admin, or a caller fluent in the phrase's language, confirms a draft. `confirm_draft_phrase`.
- [x] An archived phrase leaves the feed and search. Triggers.
- [ ] A phrase's author can remove it, and an admin can remove any phrase and undo that (see Removal). Today only an admin archives a phrase. `atlas/public-content`.
- [ ] A phrase cannot skip confirmation. Today the client chooses `draft` on insert, and the INSERT policy does not constrain it.
- [ ] `confirm_draft_phrase` confirms only drafts. Today it does not check `draft = true`. `atlas/phrases` shows it (probe "Confirm a phrase that is not a draft"); `atlas/phrases-refactored`.
- [x] An admin can set `draft` back to true. The admin UPDATE policy allows it.
- [ ] An admin can change a phrase's columns, except `only_reverse`, `id` and `created_at`. Today the admin UPDATE policy pins no columns. `atlas/phrases` shows it (column probes).
- [ ] An archived phrase keeps its children: cards, playlist links, comment links and translations stay, and where its card was, the app says "archived" and does not render its content. No new reference to an archived phrase can be made, and the database refuses one. Today nothing cascades and nothing refuses a new reference, and `phrase_stats` still counts learners. `atlas/public-content` probes it (probe "Point a new row at a removed phrase").
- [ ] Confirm rights need an account that has declared the phrase's language at fluent. Where the declaration was made, as a guest or after sign-up, decides nothing. A guest may declare one language, and it counts as their fluent language; the rest come after sign-up. Today the database rule holds, and a guest can declare languages with an update of `languages_known`. `atlas/phrases-refactored`.
- [ ] The confirm button is offered to any member. Confirming a phrase in a language the member has not declared brings up a challenge, not a refusal: do you speak this language, and do you promise to be good. Saying yes declares the language, then confirms the phrase. A guest signs up before confirming anything. Today the button shows only to an admin or a fluent speaker.

## 7. Translation archive

`atlas/translations` models one phrase and A's and B's translations of it, and checks them against the database (`pnpm atlas run translations`). Removing a translation follows the rule for public content (see Removal), in `atlas/public-content`.

**Storage.** `phrase_translation.archived`. Live ↔ archived, by the owner or an admin (`src/components/card-pieces/add-translations.tsx`). An archived translation is visible only to its owner and admins.

**Ideal.**

- [x] Only the owner or an admin archives a translation. RLS.
- [ ] An owner does not restore their own translation, so an admin's archive sticks without recording who archived it. Today the owner can unarchive any translation of theirs. `atlas/translations` shows it (probe "An admin's archive sticks"); `atlas/public-content`.
- [ ] A translation's `phrase_id` and `lang` are fixed. Today the owner UPDATE policy lets the owner change both. `atlas/translations` shows it (column probes).
- [ ] No new translation is added to an archived phrase. Archiving and restoring a translation of an archived phrase are the app's to allow. Today a translation can be added, and it sends the phrase's author a `phrase_translated` notification about a phrase they cannot see. `atlas/public-content`.
- [ ] A removed translation does not block the same text. Its owner cannot restore it, so if it kept blocking, the text would be gone for good unless an admin restored it. Today `unique_text_phrase_lang` covers archived rows. `atlas/public-content` shows it (probe "Add a removed translation again").

## 8. Soft delete: requests, playlists, comments

All three use a boolean `deleted`. No table has `deleted_at`.

Two specs cover this section. `atlas/requests` models one request, its upvotes, one comment and that comment's phrase link (`pnpm atlas run requests`). `atlas/playlists` models one playlist, one phrase link and its upvotes (`pnpm atlas run playlists`). Removing them follows the rule for public content (see Removal), in `atlas/public-content`, and their links and upvotes are in `atlas/links` (§9). A removed request, playlist or comment takes no new upvotes, comments or phrases. A playlist takes phrases from anyone.

The old phrase-request lifecycle (`pending`, `fulfilled`, `cancelled`) was dropped from the database. `PhraseRequestStatusEnumSchema` in `src/features/requests/schemas.ts` is still exported, but nothing uses it.

| Table             | Owner                   | Admin            | Hard delete         | Notes                                                                                |
| ----------------- | ----------------------- | ---------------- | ------------------- | ------------------------------------------------------------------------------------ |
| `phrase_request`  | live → deleted, one way | both ways        | no policy           | Admin restore is in `$lang.requests.$id.lazy.tsx`.                                   |
| `phrase_playlist` | live → deleted, one way | no UPDATE policy | owner policy exists | The hard delete cascades links and upvotes.                                          |
| `request_comment` | live → removed          | —                | owner policy exists | Triggers blank `content` and soft-delete the comment's phrase links on false → true. |

A removed comment is a tombstone: it keeps its place in the thread with empty content.

**Ideal.**

- [x] A removed comment keeps its place in the thread, with blank content. Triggers.
- [ ] An owner update changes only the columns it means to. Today the owner UPDATE policies pin no columns: a requester can set `upvote_count`, and a commenter can move a comment to another request or parent. `atlas/requests` and `atlas/playlists` show it (column probes); `atlas/links` shows a count set by hand (probe "Set a count by hand").
- [ ] A commenter does not restore their own removed comment, and an admin can. Today a commenter can set `deleted` back to false, and no policy lets an admin. `atlas/public-content`.
- [ ] An admin who undoes a removal gets the comment back as it was. Today removing a comment blanks its text and marks its phrase links deleted, so an undo brings back an empty comment without its phrases. `atlas/public-content` and `atlas/links` show it (probes "Restore a removed comment" and "Remove a comment that has a phrase").
- [ ] A tombstone cannot take new content. Today the blanking trigger fires only on false → true, so a later update can write new content onto it. `atlas/requests` shows it (probe "Write on a removed comment").
- [ ] Removing a comment never removes its replies. Today a hard delete of a comment cascades to every reply. `atlas/requests` shows it (probe "Erase a comment that has other people's replies").
- [ ] Requests, playlists and comments are never hard-deleted, as `docs/database.md` says. Today playlists and comments have hard DELETE policies. `atlas/playlists` and `atlas/requests` show it (`ErasePlaylistA`, `EraseCommentB`).
- [ ] A removed request is closed to everyone, its owner included: no new comments, no upvotes on it or on its comments, and no new phrase links on its existing comments. The database refuses them, and the app does not show the controls. Today all of these can still be added, and a new comment or upvote sends a notification. `atlas/requests` shows them stopped only by the app, and `atlas/comment-upvotes` shows an upvote on a comment of a removed request; `atlas/public-content` and `atlas/links`.
- [ ] A comment carries at most four phrases, all on its own request. The database holds the rules `create_comment_with_phrases` holds today. Today a direct insert can link more phrases, or name another request. `atlas/requests` shows both (probes); `atlas/links`.
- [ ] A playlist takes phrases from people other than its owner. Its owner can remove any phrase on it, and whoever added a phrase can remove that one. Today any member can add a phrase to another person's playlist, the owner cannot remove it, and the app shows the phrase controls to the owner only. `atlas/playlists` shows it (`LinkB`); `atlas/links`.
- [ ] A removed playlist is closed to new phrases and upvotes. Removing a phrase and taking back an upvote stay allowed. Today a removed playlist still accepts phrases and upvotes. `atlas/public-content` and `atlas/links`.
- [ ] An admin can undo a playlist's removal, and its owner cannot. Today the owner's policy is one way, and `phrase_playlist` has no admin UPDATE policy, so an admin can neither remove nor restore a playlist. `atlas/public-content`.
- [ ] A playlist's language is fixed after creation, for the same reason as a deck's. Today the owner can change it. `atlas/playlists` shows it (column probes); `atlas/public-content` (probe).

## 9. Upvotes, links and tags

Three specs cover this section: `atlas/comment-upvotes`, `atlas/message-tags` and `atlas/phrase-tags` (`pnpm atlas run <feature>`). Request upvotes and comment links are in `atlas/requests`, and playlist links and upvotes in `atlas/playlists` (§8). `atlas/links` models the intended design for every link and upvote (see Removal).

**Upvotes.** `phrase_request_upvote`, `phrase_playlist_upvote` and `comment_upvote`. States: none → upvoted ↔ not upvoted. The client toggles `deleted` (`upvote-request-button.tsx` and its siblings). The trigger `guard_soft_delete_only` allows only `deleted` to change. Count triggers keep `upvote_count` in step.

**Links and tags.** `comment_phrase_link`, `playlist_phrase_link`, `phrase_tag` and `message_tag_link`: live ↔ deleted. A partial unique index on live rows blocks a restore that would duplicate a live `phrase_tag` or `message_tag_link`.

**In the intended design, removing deletes the row.** Taking back an upvote, or removing a phrase tag, a message-tag link, a comment's phrase link or a playlist's phrase link, deletes the row. These rows carry nothing worth keeping, so there is nothing to restore, and adding one again is an ordinary insert under the same rules as any new row. One row per pair is a plain unique key. A phrase added to a playlist again goes to the end, without its old position and link. This is a deliberate exception to the soft-delete convention in `docs/database.md`. Requests, playlists, comments, phrases and translations stay soft-deleted (§8). Tag removal is cleanup, not moderation, so a member may tag a phrase again after an admin removed the tag. An admin may delete any link, an upvote included.

**Ideal.**

- [ ] An upvote is there or not: taking it back deletes the row, and nobody updates one. `upvote_count` stays a stored copy of the rows, kept in step by triggers, because other people's upvote rows are private and show only as a count. Today taking an upvote back sets `deleted`, which `guard_soft_delete_only` allows alone, and the count triggers keep `upvote_count` in step. `atlas/links`.
- [ ] The creator of a request, a playlist or a comment has an implicit upvote, and it counts. No row is written for it, the creator does not vote or unvote their own, and a new one shows a count of 1. Today a trigger writes an upvote row for a request's requester, and `create_comment_with_phrases` writes one for a comment's author, so both can take theirs back; a new playlist writes no row and shows 0; and a creator can upvote their own playlist. `atlas/links` (probes "Create a request, a playlist and a comment" and "Upvote or unvote your own").
- [ ] An upvote notifies once. Today each toggle back on sends a new `request_upvoted` notification.
- [ ] A link or an upvote is deleted by whoever added it or by an admin, and a playlist's phrase link also by the playlist's owner (see Removal). Today removing marks the row deleted, and the DELETE policies differ by table: an admin cannot delete an upvote, a comment's or a playlist's phrase link, the person who tagged a phrase cannot delete the tag, and a playlist's owner cannot delete another person's phrase. `atlas/links`.
- [ ] One link per pair, held by a plain unique key. Today partial unique indexes on live rows hold it for `phrase_tag` and `message_tag_link`, and `playlist_phrase_link` and `comment_phrase_link` have none. `atlas/playlists` shows a phrase linked twice (probe "Add the same phrase twice"); `atlas/links`.
- [ ] A link cannot move to another phrase, tag, comment or playlist. Today `playlist_phrase_link` has no `guard_soft_delete_only`. `atlas/playlists` shows it (column probes, and probe "Move a phrase link onto someone else's playlist"); `atlas/links`.
- [ ] Removing a comment leaves its phrase links, so an admin's undo brings the comment back whole, and a removed comment takes no new ones. Today removing it marks them deleted. `atlas/links` (probe "Remove a comment that has a phrase").
- [ ] A phrase's tags are in the phrase's language. Today a tag of one language can be linked to a phrase of another. `atlas/phrase-tags` shows it (probe); `atlas/links`.
- [ ] An archived `message_tag` cannot be linked. Today it can. `atlas/message-tags` shows it (probe "Link an archived tag"); `atlas/links`.

## 10. Read receipts

`atlas/read-receipts` models one chat message, one notification and the friendship, and checks them against the database (`pnpm atlas run read-receipts`). `atlas/read-receipts-refactored` models the intended design: no read receipt between people who are not friends.

**Chat messages.** `chat_message.read_at`: null (unread) → a timestamp (read). `markChatRead` (`src/features/social/hooks.ts`). `chats.$friendUid.tsx` marks each message once, tracked in `markedAsReadRef`.

**Notifications.** `notification.read_at`: unread → read, one way in the client, optimistic with rollback (`src/features/notifications/hooks.ts`). Only security-definer triggers insert notifications.

**Ideal.**

- [x] Only security-definer triggers create notifications.
- [ ] A recipient can only mark a message read. Today the chat UPDATE policy checks only `recipient_uid`, so the recipient can rewrite `content`, `message_type`, `phrase_id` and even `sender_uid`, and can clear or backdate `read_at`. `atlas/read-receipts` shows it (`UnreadMessageB`, column probes); `atlas/read-receipts-refactored`.
- [ ] A notification update can only mark it read. Today the policy pins no columns. `atlas/read-receipts` shows it (`UnreadNoticeB`, column probes); `atlas/read-receipts-refactored`.
- [ ] No read receipt is sent or stored while the two people are not friends, whether one removed the other or an invite is waiting. If they become friends again, opening the thread marks the messages then. Today the UPDATE policy does not read the friendship, and the chat page marks messages read whatever its status. `atlas/read-receipts-refactored`.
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
- [ ] A switch from one user to another clears everything the first user left. Today a switch without a sign-out clears only the `['user']` queries. The in-memory collections and the localStorage keys from §3 and §13 stay.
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

`atlas/onboarding` models the profile flag, and checks it against the database (`pnpm atlas run onboarding`). `atlas/onboarding-refactored` models the intended design: the flag is a nudge in a column of its own, and the profile row is the server's to create.

**Profile onboarding.** `user_profile.flags['needs-onboarding']`, set to true by `handle_new_user`. true → false from the getting-started submit (`src/routes/_user/getting-started.tsx`) or from dismissing the nudge (`src/components/navs/onboarding-nudge.tsx`).

**Intros.** `IntroStatus = unseen | seen | affirmed` (`src/hooks/use-intro-seen.ts`), in localStorage as `sunlo-intro-<key>`. `handleClose`: unseen → seen. `handleAffirm`: any → affirmed. `reset` removes the key.

**Not modelled: the intros.** Intro status lives in localStorage, in the browser, so the atlas has nothing to act on. Not tried. It is a state domain outside the database, so it is a candidate for a redesign that handles it once, not reactively. The profile flag is in `user_profile` and is modelled.

**Ideal.**

- [ ] Getting started navigates once, after the flag write persists. Today the optimistic write re-renders `<Navigate to={nextPage}>` first. If the write rolls back, the user is on `/welcome` with a profile that still needs onboarding, and `onSubmit` navigates a second time.
- [x] A user may set the onboarding flag back to true, and nothing needs to stop them. Nothing guards it.
- [x] An account that has not finished onboarding can use the rest of the app, and the flag stays a nudge. Only the sidebar nudge (`onboarding-nudge.tsx`) and `/getting-started` read `flags['needs-onboarding']`, and the nudge can be dismissed. No policy, trigger or function in `base.sql` reads the flag.
- [ ] The onboarding flag is a plain boolean column, `needs_onboarding`, not a key in a JSON object. Today it is `flags['needs-onboarding']`, and the client writes the whole `flags` object back. `atlas/onboarding-refactored`.
- [ ] A profile row is created only at sign-up, by `handle_new_user`, and its owner never deletes it. The owner reads and updates it. Today one policy on `user_profile` covers every command, so the owner can delete the row, which cascades to other people's comments, messages and friendship rows, and a guest can insert it again with a username and a photo. `atlas/onboarding` shows it (probes); `atlas/onboarding-refactored` (`ProfileStays`).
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
- [ ] The deck stage can return to `building` or `ready`. Today, once any review exists, it cannot.
- [ ] The tools work for every delivery the agent receives. Today `page()` in `coach.ts` throws for a delivery that is not a user message with a context line, so the tools fail and the model sees the error.

## 16. Realtime channels

`bindRows` (`src/lib/collections/realtime.ts`) and the channels built on it: `useUserRealtime`, the social and notification channels, the per-thread channels for requests, playlists and phrases, and `useLanguagesRealtime` for the language counts.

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

**Rules every redesign holds.** `atlas/public-content`, `atlas/links` and the `-refactored` specs state three rules for every table they touch, and probe them with the helpers in `atlas/cross-table-rules.ts`:

- No update changes a row's `id` or `created_at`.
- `created_at` is never later than the server's time. `updated_at` is capped the same way on most tables, `user_profile` among them.
- No new row references an archived phrase.

These are to be shared trigger functions, attached to each table as its redesign is built.
