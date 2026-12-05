# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository. It stays deliberately short: what exists, where it lives, and the rules that prevent real damage. Detailed guides live in `docs/` and load on demand via the mappings below.

<!-- intent-skills:start -->

# Skill mappings - when working in these areas, load the linked skill file into context.

skills:

- task: "Creating or modifying TanStack DB collections in src/features/\*/collections.ts"
  load: "node_modules/@tanstack/db/skills/db-core/collection-setup/SKILL.md"

- task: "Writing or modifying useLiveQuery hooks, joins, filters, or derived collections"
  load: "node_modules/@tanstack/db/skills/db-core/live-queries/SKILL.md"

- task: "Wiring optimistic mutations — collection.insert, collection.update, collection.delete, writeInsert, writeUpdate in onSuccess handlers"
  load: "node_modules/@tanstack/db/skills/db-core/mutations-optimistic/SKILL.md"

- task: "Route loaders, collection.preload(), or integrating collections with TanStack Router"
  load: "node_modules/@tanstack/db/skills/meta-framework/SKILL.md"

- task: "Using React bindings — useLiveQuery, useLiveSuspenseQuery, useLiveInfiniteQuery, usePacedMutations from @tanstack/react-db"
  load: "node_modules/@tanstack/react-db/skills/react-db/SKILL.md"

- task: "Reviewing or improving codebase architecture — surfacing shallow modules, deepening seams, improving testability and AI-navigability"
  load: ".claude/skills/improve-codebase-architecture/SKILL.md"

- task: "Landing a branch — reviewing an open PR, fixing it, waiting for CI, and merging or closing it; or preparing a collecting branch for its merge to main"
  load: ".claude/skills/sunlo-ship/SKILL.md"

- task: "Cutting a release — version bump, CHANGELOG entry, tag"
  load: ".claude/skills/sunlo-release-manager/SKILL.md"

- task: "Documenting a state machine from docs/state-machines.md as a checked spec in atlas/<feature>, hammering it against Postgres, or redesigning it spec-first"
  load: "node_modules/state-atlas/skills/state-atlas/SKILL.md"

<!-- intent-skills:end -->

docs:

- task: "Writing any mutation — persistence handlers, optimistic state, refetch decisions, forms, realtime sync, feed invalidation"
  load: "docs/mutations.md"

- task: "Writing or modifying tests — scene specs, DSL commands, actors, test IDs, runtime checks"
  load: "docs/testing.md"

- task: "Styling beyond copying an adjacent pattern — semantic palettes, dark-mode flipping, button variants, Base UI data attributes"
  load: "docs/styling.md"

- task: "Building today's review manifest, bury-siblings, review phases, or anything that consumes FSRS scheduling from outside src/features/review"
  load: "src/features/review/docs.md"

- task: "Working on the prototype phrasebook search at /chats — not the friend chat"
  load: "src/features/chat/docs.md"

- task: "Working on the AI coach at /coach — its tools, turn loop, prompt or /api/coach"
  load: "src/features/coach/docs.md"

- task: "Changing a status, phase, stage or lifecycle flag (friendship, review stage, card status, soft delete, auth phases) or the guards on its transitions"
  load: "docs/state-machines.md"

- task: "Changing a crew lifecycle — agent status, runs, side-threads, cards, charter, weekly meeting, GitHub log, triage"
  load: "apps/admin/docs/state-machines.md"

- task: "Documenting or redesigning a state machine as a checked spec — atlas/<feature>, the atlas commands, the explorer"
  load: "packages/state-atlas/README.md"

- task: "Running the state atlas on Sunlo — which machines to cover, where their rules live, the seed users and row ids, the native database, reproducing a finding with psql"
  load: "atlas/README.md"

- task: "Changing database schema, migrations, seeds, or RLS; opening a PR that carries a migration"
  load: "docs/database.md"

- task: "Choosing a branch or merge method; what a merge to main deploys; previews; production builds"
  load: "docs/deployment.md"

- task: "Changing the admin crew — apps/admin/worker/crew, apps/admin/.flue, apps/admin/shared/crew.ts, CrewRoom migrations, new agents"
  load: "apps/admin/docs/architecture.md"

**Where a new doc goes:** `docs/*.md` holds cross-cutting concerns — the ones that apply wherever you are working. A doc about one domain lives beside its code as `src/features/<domain>/docs.md`, and a comment in that folder can point at it as `./docs.md`. Register either kind in the list above.

## Commands

```bash
pnpm install
cp .env.example .env    # populate from supabase outputs
supabase start          # requires Docker Desktop + Supabase CLI
supabase db reset       # apply migrations + seeds
# No Docker (e.g. Claude Code web)? Use scripts/db-native.sh to validate
# migrations/seeds against a native Postgres — see docs/database.md.

pnpm dev                # app + Worker (worker/, .flue/) at http://127.0.0.1:5173; real Workers AI needs `wrangler login`
pnpm dev:local          # the same with mocks and no remote bindings (what CI runs)
pnpm check              # typecheck with tsrs; `pnpm check:tsc` if tsrs has no binary for your OS
pnpm lint               # oxlint, then eslint for the app and for apps/admin as two processes
pnpm format             # oxfmt for TS/JS/CSS/MD/JSON; prettier only for SQL
pnpm test:unit          # vitest unit tests (no dev server or supabase needed)
pnpm scene [file]       # run scenetest specs (needs dev server + supabase running)
pnpm admin:dev          # admin app and its Worker (apps/admin), one Vite server at http://localhost:5174

pnpm run migrate        # create migration from local changes
pnpm run types          # regenerate supabase TS types
pnpm run schema         # regenerate base.sql — review the diff carefully
```

## Hard rules

- **Each piece of work lands on `main` as one commit.** A feature, fix or chore branch is squash-merged into its target, `main` or a collecting branch (`develop/<topic>`). A collecting branch already holds one commit per PR, so it lands with a rebase or a merge commit. Never commit to `main` directly. Merging to `main` deploys: Workers Builds ships the app and the Supabase integration applies new migrations, a few seconds apart. Make migrations additive where you can, so that skew does no harm (`docs/database.md`). Branches and releases: `docs/deployment.md`.
- **CI pushes are usually rejected.** GitHub refuses a push that changes `.github/workflows/` from a Claude session, because its token lacks the `workflow` scope. So hand CI changes to the maintainer as a patch in the chat (`git format-patch origin/main`), and they push it.
- **Follow-up work after a merge goes on a NEW branch name, never the merged one.** Once a branch's PR merges, that branch is done — reusing its name re-attaches to the closed PR and clutters the branch list. Branch fresh off the default (`git checkout -B <new-name> origin/main`) and push that. The `guard-merged-branch-push.sh` pre-push hook enforces this.
- **Never `vite build` without a populated `.env`.** Missing `VITE_SUPABASE_*` vars don't fail the build — they silently tree-shake the entire Supabase SDK (~640 KB) out of the bundle. Dummy-but-truthy values are fine; sanity-check with `grep -l GoTrueClient dist/client/assets/*.js`. Details: `docs/deployment.md`.
- **`collection.utils.refetch()` is a full-table fetch.** Treat it like `useEffect`: a smell needing justification. Prefer `.select()` on the write / RPCs that return rows + `writeSyncedRow`/`writeSyncedRows`. If you're about to add one, stop and check with the human first.
- **A browser test is a scenetest scene, and isolated logic gets a vitest test.** Test a helper, a collection handler or a live-query fold with vitest, in a `*.test.ts` beside its code: it runs in milliseconds and needs no dev server or Supabase. Test a user flow with a scene: markdown (`scenetest/scenes/*.spec.md`) by default, `test()` from `@scenetest/scenes` only when the flow needs Playwright mechanics markdown can't express. Never `@playwright/test`. Navigate by clicking, not by reloading (`openTo` is for the entry point only).
- **Format with oxfmt, never prettier** on TS/JS/CSS/MD/JSON (`npx oxfmt path/to/file.ts`); prettier is for SQL only. Tabs, not spaces. The pre-commit hook formats staged files automatically.
- **Base UI, not Radix** for primitives: selected tabs get `data-active` (style with `data-[active]:`), not `data-state="active"`. Verify attribute names in `node_modules/@base-ui/react/esm/` types.
- **`dark:` prefixes** — the semantic palettes flip their shade scale in dark mode, so `dark:` is only needed on a stock colour class like `bg-amber-600`. Full system: `docs/styling.md`.

## Architecture

Sunlo is a language-learning app: FSRS spaced-repetition flashcards, social features (friends, chat), user-generated phrases/playlists/translation requests, and an activity feed.

**Stack**: React 19 + TypeScript + Vite + React Compiler · TanStack Router (file-based) · TanStack DB collections + TanStack Query · Supabase (Postgres/Auth/Realtime/Storage/RPC) · Zod · TanStack Form (`useAppForm` from `src/components/form/`) · ShadCN UI + Tailwind with `@container` queries · PNPM.

**Philosophy**: local-first (optimistic collection writes, live queries over postgres views, RPCs return full objects); RLS-backed privacy; container queries keep components portable.

**Data flow**: Supabase → collections (`src/features/<domain>/collections.ts`, Zod-validated) → live queries (`useLiveQuery`) → components. Collections fetch base tables only; joins and filtering happen in live queries. Public collections use `startSync: true`; user collections use `startSync: false`, rely on RLS to scope the fetch, and are cleared on logout. Routes preload with `collection.preload()` — `await Promise.all([...])` when the route needs data at first render, `void` for fire-and-forget background loads.

**Mutations**: persistence lives on the collection (`onInsert/onUpdate` — a removal is a soft delete, so it reaches the collection as an update); components call `collection.insert/update` and wire toasts to `tx.when('settled')`. Throwing from the handler rolls back the optimistic state. A Query Collection never reloads its table after a handler, so `.select()` the write and `await` `writeSyncedRow`/`writeSyncedRows` with the returned rows before the handler returns. The optimistic value drops when the transaction ends, and the user sees whatever the synced layer holds. The old `useMutation` + manual `writeInsert`-in-`onSuccess` pattern is deprecated (`transform` label). Worked examples and exceptions: `docs/mutations.md`.

## Feature Modules (`src/features/`)

Deep-module architecture: each domain owns `schemas.ts`, `collections.ts`, `hooks.ts`, and a barrel `index.ts` (some add `live.ts`, `mutations.ts`, `store.ts`, `fsrs.ts`). Modules are deliberately wide where concepts are inseparable — `requests/` holds requests + comments + comment→phrase links + upvotes because a comment without a request is meaningless; don't split a wide module to satisfy a lint rule.

| Domain          | Schemas                                                   | Collections                                                                | Key Hooks                                                          |
| --------------- | --------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `profile`       | PublicProfile, MyProfile, LanguageKnown                   | publicProfiles, myProfile                                                  | useAuth, useProfile                                                |
| `languages`     | Language, LangTag, LangSchema                             | languages, langTags                                                        | useLanguageMeta, useLanguageTags                                   |
| `phrases`       | PhraseFull, Translation, PhraseSearch                     | phrases, phrasesFull (live)                                                | useLanguagePhrases, usePhrase                                      |
| `deck`          | Deck, Card                                                | decks, cards, cardsWithReviews (live)                                      | useDeck, useDeckCards, useDeckPids, useCardScheduling              |
| `review`        | CardReview, DailyReviewState                              | cardReviews, reviewDays                                                    | useReviewsToday, useReviewMutation                                 |
| `requests`      | PhraseRequest, RequestComment, CommentPhraseLink, upvotes | phraseRequests, comments, commentPhraseLinks, upvotes                      | useRequest, useRequestCounts, useOneComment, useCommentPhraseLinks |
| `social`        | FriendRequestAction, FriendSummary, ChatMessage           | friendRequestActions, chatMessages, friendSummaries + relationsFull (live) | useRelationFriends, useAllChats, useSocialRealtime                 |
| `chat`          | ChatQuery, ChatTurn, ChatResultPhrase                     | (zustand store, no collection — prototype phrasebook search)               | useChatStore, useChatTurns, useChatSearch                          |
| `coach`         | coachToolInputs, CoachInitialData (Valibot, for Flue)     | (none — the conversation lives in the Flue agent; zustand for page state)  | useCoach, useDeckMeter, useCoachThread                             |
| `notifications` | Notification                                              | notifications                                                              | useNotifications, useUnreadCount, useMarkAsRead                    |
| `playlists`     | PhrasePlaylist, PlaylistPhraseLink                        | phrasePlaylists, playlistPhraseLinks                                       | useOnePlaylist, useLangPlaylists                                   |
| `feedback`      | FeedbackForm, FeedbackKind                                | (none — insert-only; a signed-out sender cannot read the row back)         | useSendFeedback                                                    |
| `feed`          | FeedActivity                                              | (uses React Query — the one `useInfiniteQuery` feature)                    | useFeedLang                                                        |

**Imports**: consumer code (routes, components) imports from the barrel (`@/features/deck`); cross-domain wiring imports specific files (`@/features/deck/collections`); intra-feature imports are relative (`./schemas`). Always use the `@/` alias otherwise.

**Cross-domain hooks** (`src/hooks/`): `usePhrase()` (composite-phrase — full phrase split by known languages), `useCompositePids()` (recommended phrases + pid arrays), a search-hook family (`use-hybrid-search`, `use-local-search`, `use-semantic-search`, `use-trigram-search`, `use-merged-search` + `search-config.ts`), `useLinks()` (nav routes + badges), `useTitleBar()`, `useDebounce`, `useFontPreference()`, `useIntroSeen()`, `useIsMobile()`, `useRequireAuth()`.

**Cross-cutting lib** (`src/lib/`): `supabase-client.ts`, `query-client.ts`, `use-auth.ts` + `auth-lifecycle.ts` (clears user collections on sign-out, preloads profile on sign-in), `collections/` (local-cache, safe-write), `dayjs.ts`, `utils.ts`, `languages.ts`, `flags.ts`, `ui-prefs.ts`.

## Admin app (`apps/admin/`)

The team dashboard at `admin.sunlo.app` is its own Vite app and pnpm workspace package, deployed to Cloudflare by Workers Builds on every merge to `main` as the `sunlo-admin` Worker, which serves the static files and the API for `/api/*`. Its front page is the Common Room, where the admin works with AI agents built with [Flue](https://flueframework.com) in `apps/admin/.flue/`, which `@flue/vite` builds into the same Worker as one Durable Object per agent; each subject also has a room of its own at `/room/<room>`, such as the Command room, where Riker and Data help you make command decisions. The Common Room, the subject rooms and each agent's workspace live in the `CrewRoom` Durable Object in `apps/admin/worker/crew/`. It imports the main app's code through `@/` (which points at the root `src/`) and its own code through `~/`. The main app never imports from `apps/admin`, which keeps admin code out of the user-facing bundle. Admin reads are SQL in the Worker, run as `admin_reader`, a read-only Postgres role with `bypassrls` and column grants that hide message bodies; never add an RPC for an admin read. The one exception is text strangers write to the crew (feedback): `admin_reader` cannot see it, so `run_sql` never can, and the Worker reads it with the admin's own token and RLS. The Worker verifies the admin's Supabase token and checks `admin_user` itself. Writes (none yet) go through the admin's own session and RLS. Details: `apps/admin/README.md`.

## Cloudflare worker (`worker/`)

One Worker (config: root `wrangler.jsonc`) serves the Vite build as static assets and runs for `/api/*` and `/learn/*`, so each deployed version holds an app and an API from the same commit. `vite build` makes both (`dist/client`, `dist/sunlo`) through `@cloudflare/vite-plugin` and `@flue/vite`. The entry is `.flue/app.ts`: it mounts the coach, a [Flue](https://flueframework.com) agent with one Durable Object per conversation (`.flue/agents/coach.ts`), then `worker/index.ts` for the app's own routes. `/api` is a Hono app for endpoints that call Cloudflare bindings (Workers AI today: photo extraction, semantic search and the coach); every route but `/api/search` requires a signed-in user's Supabase access token, which the app sends through `postWorkerApi` (`src/lib/worker-api.ts`) to its own origin. `/learn/*` serves Open Graph tags to crawlers. Cloudflare's Git integration (Workers Builds) deploys `main`; `.github/workflows/cloudflare.yaml` runs `scripts/cf-preview.sh` to upload a preview per PR, against its Supabase preview branch if it has one and production otherwise. The worker may import plain modules and types from `src/`; `src/` never imports from `worker/`. Details: `worker/README.md`.

## Routing (`src/routes/`)

TanStack Router, file-based: `_auth` = auth layout, `_user` = main layout, auth optional (a route that needs sign-in calls `useRequireAuth()`), `$lang` = dynamic 3-letter language code, dot notation nests paths (`$lang.review.go.tsx` → `/learn/$lang/review/go`), `.lazy` = lazy-loaded, `.index` = index route, `-`-prefixed files = co-located non-route components.

Route context carries `{ auth, queryClient }` — access auth via `Route.useRouteContext()` → `auth.isAuth, auth.userId, auth.userEmail, auth.userRole`. Navbar title/icons are set with the `useTitleBar()` hook, not route context.

## Conventions

- **Naming**: camelCase variables; PascalCase Zod schemas (`PhraseFullSchema`) inferring types with a `Type` suffix (`PhraseFullType`); snake_case DB fields; PascalCase components in kebab-case files; `lang` for 3-letter codes, `pid` for phrase ids; type-only files use `.d.ts`. Prefer a 2-word variable name to a 1-word name that needs a code comment.
- **Types**: prefer `Array<SomeType>` over `SomeType[]`; ids are `uuid` (string alias in `src/types/main.ts`); generated DB types in `src/types/supabase.ts`.
- **`getKey` must return the row's real unique id.** Most collections use `item.id`, but not all (decks/languages → `item.lang`, profiles → `item.uid`, upvotes → the foreign key, link/composite-PK tables → composite strings) — always check the source table's unique constraint.
- **Query keys** mirror collection ids (`['public', 'phrase_full']`).
- **Dates**: `todayString()` (`@/lib/utils`) uses a 4am cutoff, not midnight — some people study after midnight; `ago()` and friends from `@/lib/dayjs`.
- **UI**: always use the generic components (`<Input>`, `<Textarea>`, `<Button>`); toasts via `toastSuccess()`/`toastError()` from `@/components/ui/sonner`; `cn()` for conditional classes; `start`/`end` not `left`/`right` (RTL); `rounded-2xl` for interactive elements, `rounded` for cards; standard Tailwind classes over arbitrary values. Colors are ordinary Tailwind shades on semantic palettes (`bg-primary-100`, `text-danger-800`, `hover:bg-primary-200`) — full system and button-variant roles in `docs/styling.md`.
- **DB**: singular table names, uuid primary keys, `created_at timestamptz default now()`, RLS on every `uid` table — never expose one without it. Workflow and seed conventions in `docs/database.md`.
- **Test selectors**: use semantic `data-testid`s (`affirm-community-norms-button`), `data-key` for list items; register new ids in `scenetest/TEST_IDS.md`, or in `apps/admin/TEST_IDS.md` for the admin app, so an admin-only PR changes nothing outside `apps/admin/`.
- **Realtime**: three sync postures — user tables stream on one long-lived `uid`-filtered channel (`useUserRealtime`); a detail route mounts a per-entity channel for its thread (`useRequestRealtime` / `usePlaylistRealtime` / `usePhraseRealtime`); Public Library content gets no realtime. Bind frames with `bindRows` (`src/lib/collections/realtime.ts`), which writes through `writeRealtimeRow`. Full decision guide: `docs/mutations.md`.
- **Other libs**: zustand v5 (review + chat stores), dayjs, recharts, sonner, lucide-react, ts-fsrs.
