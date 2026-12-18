# Mutations, Forms & Realtime

## Mutations Pattern

**Standard:** define persistence on the collection itself via `onInsert / onUpdate` handlers (always soft delete or archive with row updates, because the realtime slicing and RLS are funny about deletes), then call `collection.insert / update` from components. The optimistic update lands in the same tick; throwing from the handler rolls it back automatically. Attach success/error UX to the returned transaction's `tx.when('settled')`.

```typescript
// features/<domain>/collections.ts — persistence lives here
export const cardsCollection = createCollection(
	queryCollectionOptions({
		// ...id, queryKey, queryFn, getKey, schema...
		onInsert: async ({ transaction }) => {
			const rows = transaction.mutations.map((m) => m.modified)
			const { data } = await supabase
				.from('user_card')
				.insert(rows) // one request, however many rows the transaction sent
				.select() // ask for the rows back so the handler can write them
				.throwOnError()
			await writeSyncedRows(
				cardsCollection,
				data?.map((row) => CardSchema.parse(row)) ?? []
			)
		},
	})
)

// component — declare the optimistic intent, react to collection state
const addCard = (phrase: PhraseType, status: CardStatus) => {
	const nowIso = new Date().toISOString()
	const tx = cardsCollection.insert(
		directionsForPhrase(phrase.only_reverse).map((direction) => ({
			id: crypto.randomUUID(),
			uid: userId,
			phrase_id: phrase.id,
			lang: phrase.lang,
			status,
			direction,
			created_at: nowIso,
			updated_at: nowIso,
		}))
	)
	tx.when('settled').then(
		() => toastSuccess(STATUS_TOAST_MESSAGES[status]),
		(err) => {
			toastError('Failed to add this card to your deck')
			console.error('rolled back', err)
		}
	)
}
```

The component subscribes to the collection via `useLiveQuery`, so the card appears in the deck in the same tick and disappears again if the server rejects the write.

A handler that updates rather than inserts can only batch when every row takes the same column values — `groupUpdatesByChanges` finds those groups. Otherwise it sends one request per mutation inside a `Promise.all`.

Batching also keeps rows that belong together consistent. Each request is one statement, and the server applies all of it or none of it. When two requests split one change and only the first succeeds, the handler throws. The client then rolls back both rows, but the server keeps the first write. Pass `groupUpdatesByChanges` a scope to keep such rows in one group. `cardsCollection` scopes by `uid` and `phrase_id`, so a phrase's forward and reverse cards change in one request.

See `src/components/card-pieces/card-status-dropdown.tsx` for the call site this example is drawn from. See also the [TanStack DB optimistic-mutations skill](../node_modules/@tanstack/db/skills/db-core/mutations-optimistic/SKILL.md) for `createOptimisticAction` (multi-collection atomic mutations) and `createPacedMutations` (auto-save / debounce / throttle).

### When the optimistic state is worse than waiting

`collection.insert / update` take `{ optimistic: false }`. The handler still runs and the transaction still resolves through `tx.when('settled')`; the row just never enters the optimistic layer, so it appears when the handler writes the server's row back.

Reach for it when a rollback would be more confusing than a wait: when the server refuses some writes, and showing one for a moment and then taking it back is worse than a button that waits and reports the error. No call site needs it today.

This is the exception, not the default. Most writes are safe to show immediately: the server accepts them, and the optimistic value is what the user came to see.

### When the order of writes matters

Two writes from one client travel as two requests, and the server can start the second one first. When the result depends on their order, send them through `createPacedMutations` with `queueStrategy`: each call is still optimistic, but the queue starts a transaction only after the previous one finishes. `sendFriendRequestAction` (`src/features/social/collections.ts`) does this, because an invite that reached the server after the cancel that followed it would stand. The paced mutation's `mutationFn` persists the rows, so its collection needs no `onInsert`.

**Reasonable exceptions:**

- **Realtime sync handlers** writing supabase channel events into a collection (`writeRealtimeRow(chatMessagesCollection, row)` inside a `postgres_changes` callback) — that's sync, not a mutation.
- **Mutations that write several collections in one server round-trip** (e.g. `create_comment_with_phrases`, which writes the comment, its phrases and the links together) — `createOptimisticAction` keeps the optimistic writes across those collections atomic.

## Write the rows back instead of refetching

A Query Collection does not reload its table when a handler returns. The handler asks the supabase API for every affected row with `.select()`, and awaits `writeSyncedRows` to write them into the collection. This keeps the collection current without a full-table fetch.

A collection holds two layers. The optimistic layer carries your change from the moment you make it. The synced layer holds what the server last told us. When the transaction ends, the optimistic overlay drops and the user sees only the synced layer, so the handler has to write back the server's affected rows before it returns, or else the UI drops all traces of the newly mutated row.

Trust the server's row over your local copy. "The optimistic value already matches the server" is an assumption, not a fact — check it with `should()` rather than build on it.

Treat `collection.utils.refetch()` like `useEffect`: it re-runs the collection's `queryFn`, pulling the whole table to confirm one row, so stop and check with the human before adding one.

### What to write back, per operation

```typescript
// update — .select() the row, then write it back
const { data } = await supabase
	.from('phrase_translation')
	.update(changes)
	.eq('id', m.original.id)
	.select()
	.throwOnError()
const row = data?.[0]
if (row)
	await writeSyncedRow(
		phraseTranslationsCollection,
		TranslationSchema.parse(row)
	)

// insert — one .select() returns every row the transaction sent
const { data } = await supabase
	.from('phrase_translation')
	.insert(submitted)
	.select()
	.throwOnError()
await writeSyncedRows(
	phraseTranslationsCollection,
	data?.map((row) => TranslationSchema.parse(row)) ?? []
)

// delete — soft-delete instead: `.update({ deleted: true })` and write the
// row back like any other update
```

`writeSyncedRows` handles collection upserts safely, using whole-row replacements — a detail that matters when a collection is based on a view that adds columns to the base table, such as `phrasesCollection`, which writes `phrase` but reads `phrase_meta`. Spread the row you hold under the one the server returned.

```typescript
const current = phrasesCollection.get(m.original.id) ?? m.original
await writeSyncedRow(
	phrasesCollection,
	PhraseSchema.parse({ ...current, ...row })
)
```

An insert into the same collection needs no spread, because the schema's defaults are already right for a row nobody has touched yet — a phrase you just created has no learners.

### Check the assumption with `should()`

The old rule leaned on "our optimistic value matches the server." Several handlers already `.select()` the row and feed it to `should()` — that is the right instinct, and the returned row should then be written down as well. One `.select()` serves both: the check catches a wrong mental model in dev, and the write keeps the collection correct in production.

```typescript
const { data } = await supabase
	.from('user_card_review')
	.update(changes)
	.eq('id', id)
	.select()
	.throwOnError()
const row = data?.[0]
should(
	`user_card_review ${id} server row matches the submitted update`,
	rowMatches(changes, row),
	{ submitted: changes, returned: row }
)
if (row)
	await writeSyncedRow(cardReviewsCollection, CardReviewSchema.parse(row))
```

`rowMatches(submitted, row)` is that comparison: every field the handler submitted comes back unchanged on the server's row. A missing row passes (a soft delete may not be selectable back under RLS), and `created_at` / `updated_at` are the server's to set. `allRowsMatch(submitted, returned)` is the insert-handler form — one matching row back per row sent.

`should()` reports to the observer panel in dev and test, and the Vite plugin strips it from production builds, arguments included. See `docs/testing.md`.

### One way into the synced layer

Every write to the synced layer goes through `src/lib/collections/synced-row.ts`. It has one function for each source of a row:

```typescript
// a mutation's ack, inside a handler or mutationFn
await writeSyncedRow(collection, row) // writeSyncedRows(collection, rows) for many

// a realtime frame
writeRealtimeRow(collection, row)
```

The two behave differently on purpose. `writeSyncedRows` writes the handler's rows whatever the collection shows, because they are the server's answer, and the screen shows them once the optimistic state drops. They also land while the collection's first fetch is still in flight. `writeRealtimeRow` drops a frame for a collection nothing has loaded, so a frame never starts a fetch, and it logs a write that fails instead of throwing. Most frames echo this client's own writes, and writing them costs little: TanStack DB publishes no change for a row identical to the one it holds, so no live query re-runs.

There is no helper for dropping a row, because nothing drops one — a removal sets a flag, and reaches the collection as an ordinary update. No collection configures an `onDelete` handler, so a stray `collection.delete()` throws `MissingDeleteHandlerError`. Which flag each table uses, and what a removed row still shows, is `docs/database.md`.

Pass the whole row — the key comes from the collection's own `getKeyFromItem`. Prefer the plural form for a handler's ack, which usually has more than one row: it writes them in one commit.

One thing the caller does owe it: **preload a collection in the route loader wherever its rows are displayed.** A realtime frame for a collection nothing has loaded is dropped, and the row waits for the next fetch.

**Where the rule applies:** every persistence handler and every realtime binding. Two kinds of call site still use `collection.utils.*` directly, and both are deliberate:

- **A partial update that must merge**, like `card-status.ts` patching `count_learners` onto a `phrasesCollection` row. `writeSyncedRow` upserts, and upsert **replaces** — it needs the whole row.
- **The deprecated `useMutation` + `writeInsert`-in-`onSuccess` sites.** See #758; they pick the rule up as they move onto collection handlers.

A new site outside those two is a sign the row should go through the collection.

### Realtime is a backstop, not the mechanism

A realtime frame arrives after the database commits, so it carries the truth and is safe to write into the synced layer. But a collection that is only correct once the frame lands is wrong until then, and stays wrong whenever the socket is down. Make the handler correct on its own; let realtime cover the writes made by other clients and other devices.

Bind frames with `bindRows(channel, table, filter, collection, parse)` from `src/lib/collections/realtime.ts` (pass `undefined` as the filter to take the whole table), which folds INSERT and UPDATE through `writeRealtimeRow` (above). Which channel a binding belongs on is a posture decision — see [Sync postures](#sync-postures--which-tables-sync-how).

**Rows can arrive out of order.** The ack for a later write often lands before the frame of an earlier one, and a slow ack can land after a later write's frame. Both helpers skip a row whose `updated_at` is older than the row the collection holds, so a late row cannot undo a newer write. Equal timestamps still write, and so does a row without `updated_at`. "Holds" means the row once every write TanStack DB has accepted applies (`_state.getAcceptedSyncedRow`). It is not `collection.get()`, which shows the optimistic row and the client's clock. It is not `base` either: while a transaction persists, TanStack DB holds an accepted write back, and `base` still shows the row from before it. The check needs the server to bump `updated_at` on every write: see `set_updated_at` in `docs/database.md`.

**INSERT and UPDATE frames are RLS-scoped; DELETE frames are not.** Supabase tests each subscriber's policies against the new row, so an insert or update reaches you only if you could have fetched that row yourself. It cannot do the same for a delete, because the row is already gone by then. So every delete on a published table reaches every subscriber of that table, whoever owned the row.

A delete frame also carries only the table's replica identity — the primary key, unless the table is set to `replica identity full`. Every other column is absent.

So nothing subscribes to DELETE and nothing hard-deletes. Four places carry that, to grep:

|           |                                                                                |
| --------- | ------------------------------------------------------------------------------ |
| the flag  | `deleted` or `archived` on the row — `docs/database.md` says which, per table  |
| the write | `collection.update(key, (draft) => { draft.deleted = true })` at the call site |
| the read  | the `*Active` collections in each feature's `live.ts`                          |
| the guard | no `onDelete` handler anywhere, so `collection.delete()` throws                |

**State the filter once, in a derived collection.** `phraseRequestsActive`, `commentsActive`, `phraseTagLinksActive` and the rest live in each feature's `live.ts` and pre-filter `deleted = false`; read sites use those and say nothing about the flag. Filter inline only where the flag is what the component is showing — the upvote button reads `upvote.deleted` to pick filled or outline, so it wants the raw collection.

The phrases domain uses two named collections instead of an `*Active` suffix, because both collections have callers. `phrasesComposed` holds every phrase and every translation; `useLangPhrasesRaw` and `useOnePhrase` read `phrasesComposed` for the two admin screens, which must show an archived phrase so an admin can moderate the archived phrase. `phrasesFull` drops archived phrases and archived translations; browse, search, review and playlists read `phrasesFull`. `AddTranslationsDialog` is the one exception, and queries `phraseTranslationsCollection` directly, because the dialog restores an archived translation and must list the archived translation first.

**A collection's `queryFn` never filters `deleted` itself.** Two layers already decide what a client holds and what it shows, and a third opinion in the fetch only makes the collection disagree with its table: RLS decides which rows this user may read at all, and the live queries decide which of those to render. A handler's `.select()` write-back puts the just-flagged row into the synced layer regardless, so a `queryFn` that filtered would give a collection whose contents depend on whether you flagged the row this session or reloaded since.

**If we ever publish a soft-deleted table**, one flag is not enough: the UPDATE that sets `deleted` is exactly the frame RLS will withhold, if the SELECT policy narrows on it (see `docs/database.md`). It would take two steps — a `deleting` state the policy still admits, which subscribers receive and act on by dropping the row themselves, then the final `deleted` state they never see and no longer need. A client holding a row for the moment between the two is not a leak: it was allowed to read that row already.

## Mutation Best Practices

- **Persistence lives on the collection** via `onInsert/onUpdate` handlers; call sites use `collection.insert / update` for optimistic local state
- **Throw from the handler** to roll the optimistic state back
- **Await the write-back of the server's rows before the handler returns** — a handler that writes nothing back leaves the user looking at the pre-mutation row. See [Write the rows back instead of refetching](#write-the-rows-back-instead-of-refetching)
- **Wire success/error toasts to `tx.when('settled')`** at the call site — `onSuccess` errors won't masquerade as mutation errors anymore
- **Subscribe to collection state with `useLiveQuery`** so the UI reflects the optimistic value (and snaps back on rollback) without ad-hoc local state
- For a mutation that writes several collections in one round-trip, see `createOptimisticAction` in the TanStack DB optimistic-mutations skill

## The deprecated pattern: `useMutation` + `onSuccess` + `collection.utils.write*`

Migration defined in #625; the remaining call sites carry the `transform` label and move as they are touched. Grep for them with `\.utils\.write(Insert|Update|Delete)`.

It looked like this: a `useMutation` calling supabase itself, then syncing the collection by hand in `onSuccess`. Two things are wrong with it.

- **The optimistic update isn't one.** Local state only changes after the server answers, so the user waits for a round-trip to see their own click.
- **A successful write can report failure.** React Query routes an error thrown in `onSuccess` to `onError`, so if the hand-written sync throws, the row is saved and the user is told "Failed to create".

Both go away when persistence moves onto the collection. The call site becomes one line, and the toast hangs off the transaction:

```typescript
const tx = phrasesCollection.insert({ id: crypto.randomUUID(), ...values })
tx.when('settled').then(
	() => toastSuccess('Created!'),
	(err) => {
		toastError('Failed to create')
		console.error('rolled back', err)
	}
)
```

The row appears in the same tick and disappears again if the server rejects it. Most of the time you can drop the success toast too — the user can see the thing they made.

## Standard Form Pattern

Forms use **TanStack Form** through the app's composed hook — `useAppForm` from `src/components/form/form-hook.ts` (built with `createFormHook`). Do not import `useForm` from other form libraries; react-hook-form was removed.

1. Define a Zod schema for validation and pass it to the form's `validators`
2. Create the form with `useAppForm({ defaultValues, validators, onSubmit })`
3. Build fields from the pre-wired components registered in `form-hook.ts` — `form.AppField` with `EmailInput` / `PasswordInput` / `TextInput` / `TextareaInput`, plus `FormAlert` and `SubmitButton` form components
4. In `onSubmit`, call the collection mutation (`collection.insert/update`) and wire toasts to `tx.when('settled')`
5. Copy an existing form (e.g. `src/components/requests/request-form.tsx`, `src/components/login-card-body.tsx`) rather than wiring from scratch

## Sync postures — which tables sync how

Every collection loads with a full-table fetch: RLS scopes a user table to the subscriber's own rows, and the public tables are small enough to take whole. What differs is how a collection hears about **other people's writes** after that fetch. Three postures cover the app; pick one before wiring any new realtime.

### 1. User tables — one long-lived channel, filtered on `uid`

The tables the signed-in user owns: decks, cards, reviews, upvotes, profile. `useUserRealtime` (`src/hooks/use-user-realtime.ts`) binds all of them onto one channel filtered on `uid=eq.<userId>`, subscribed in the `_user` layout and torn down on sign-out. Each table is one `bindRows` call:

```typescript
channel = bindRows(channel, 'user_card', mine, cardsCollection, (row) =>
	CardSchema.parse(row)
)
```

This posture is what keeps two devices in step. If these tables grow, the initial fetch can add a recency filter later; the realtime binding stays the same either way.

Two features subscribe outside this hook, because they react to an event rather than sync a collection: `src/features/notifications/hooks.ts` and `src/features/social/hooks.ts`. The social tables are also the two-party exception to the filter: both sides of a chat need the frame, so those bindings carry no `uid` filter and lean on RLS alone.

### 2. Thread tables — a surgical per-entity channel, mounted on the detail route

The entity a detail route shows, plus the rows that hang on it. This is not full-table slicing: every binding on the channel filters to one entity's id, and the channel lives only while the route is mounted — mount on navigate in, tear down on navigate out.

| Detail route | Hook                      | Bindings (filter column)                              |
| ------------ | ------------------------- | ----------------------------------------------------- |
| request      | `useRequestRealtime(id)`  | `request_comment`, `comment_phrase_link` (request_id) |
| playlist     | `usePlaylistRealtime(id)` | `playlist_phrase_link` (playlist_id)                  |
| phrase       | `usePhraseRealtime(id)`   | `phrase_tag` (phrase_id)                              |

While you look at a thread, sync is greedy: another user's comment, attached phrase, or removal lands live. Removals stream because every published table here keeps an open SELECT policy — a removed comment is a blanked tombstone, and the link tables' rows are bare ids, so hiding the flagged ones bought nothing. Each hook lives in its feature's `hooks.ts`, opens one channel named `<entity>-thread-<id>`, and shares `bindRows` with posture 1. Frames write into the base collections, and the `*Active` derived collections drop a row the frame flags `deleted` in the same tick.

**The entity rows themselves are not bound yet.** `phrase_request`, `phrase_playlist`, `phrase` and `phrase_translation` narrow their SELECT policies on `deleted`/`archived` to hide flagged rows' content, and a table narrowed that way must not publish — the removal frame would reach only its owner (`docs/database.md` "Gotchas", enforced by `src/lib/realtime-publication.test.ts`). So a request's status, `upvote_count` and prompt edits do not stream yet. Publishing them waits on the two-step `deleting` design in [Realtime is a backstop](#realtime-is-a-backstop-not-the-mechanism); when the `phrase` row does publish, its binding must spread the held row under the frame, because a frame comes off the base table and lacks the `phrase_meta` view's stats columns.

### 3. Public Library content — no realtime (yet)

Everything else public: the phrase corpus on browse and search surfaces, tags, message tags, public profiles. Fetched, then kept current by mutation write-backs and the next stale refetch. A phrase someone else adds shows up on the next fetch, and nothing on those screens claims to be a live thread, so that is enough.

The one exception is the `language` rows, which carry the learner and phrase counts. Only triggers write them, so the client has no write-back to keep them current. `useLanguagesRealtime` (`src/features/languages/hooks.ts`) binds the whole table with no filter, from the `_user` layout, for signed-in and signed-out visitors alike. An alias language's counts stay 0, so its row never sends a frame.

The posture is per-context, not per-table: `phrase` is Public Library content on a browse list and a thread entity on its own detail page. A table joins the realtime publication once; whether any client hears its frames depends on which route is mounted. `phrase` itself does not publish yet — see `docs/database.md` "Gotchas" and #793.

### Adding a new realtime surface

1. Pick the posture: a new user table joins the `useUserRealtime` channel; a new detail route gets its own `use<Entity>Realtime` hook in its feature's `hooks.ts`; Public Library content gets nothing.
2. Add the table to the `supabase_realtime` publication in a migration (idempotent DO-block pattern: `supabase/migrations/20260831120000_enable_realtime_for_thread_tables.sql`). A table not in the publication streams nothing, silently — and check `docs/database.md` first if the table soft-deletes, because the SELECT policy decides who hears the removal.
3. Bind with `bindRows` and let `writeRealtimeRow` do the writing. INSERT and UPDATE only.

## Query Configuration

Default query settings (from `src/lib/query-client.ts`): `staleTime` 2 minutes, `gcTime` 20 minutes, `refetchOnWindowFocus: false`, `refetchOnMount: false`. Collections handle most caching, so these are relatively conservative.

## Feed System

The feed is the one feature that uses `useInfiniteQuery` instead of collections, due to cursor-based pagination:

- **Query hooks**: `useFeedLang(lang)`, `useFilteredFeedLang(lang, filterType)`, `useFriendsFeedLang(lang)`, `usePopularFeedLang(lang)` — each has a filtered variant
- **Cursor**: `created_at` timestamp, 20 items per page, popular feed also sorts by `popularity` descending
- **Cache invalidation**: `useInvalidateFeed()` manually resets all feed query caches after mutations
- **Feed types**: 'request', 'playlist', 'phrase'
- **Client-side folding**: Removes child phrases from feed to avoid duplication (see `$lang.feed.tsx`)
