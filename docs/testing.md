# Testing

Two kinds of test cover the app:

- **Isolated logic is a vitest test.** A helper, a collection handler or a live-query fold gets a `*.test.ts` beside its code, run with `pnpm test:unit`. Vitest runs in milliseconds and needs no dev server or Supabase, so prefer it for anything that does not need a browser. `src/lib/collections/synced-row.test.ts` and `src/features/deck/collections.test.ts` are examples.
- **A user flow in the browser is a scenetest spec.** Scenetest replaces raw Playwright for every browser test. Scenetest specs are readable markdown files that describe user journeys at a high level — they're easier to write, easier to review, and keep browser orchestration separate from state assertions.

```bash
# Run all scenetest specs
pnpm scene

# Run a specific scene file
pnpm scene scenetest/scenes/decks.spec.md

# Run every scene the way CI does: one process per team, at the same time
pnpm scene:ci
```

Scene specs located in `/scenetest/scenes/` directory (`.spec.md` files). Requires the dev server (`pnpm dev`) and Supabase to be running locally. Config is in `scenetest/config.ts`.

`pnpm scene:ci` runs `scenetest/support/run-teams.mjs`. If no app answers on port 5173, it builds the app in test mode (`pnpm build:scenes`, which keeps the inline checks) and serves the build for the run. If an app already answers there, it uses that app. See [Running scenes in parallel](#running-scenes-in-parallel).

**Strong default: Markdown scenes + inline runtime checks.** Three authoring surfaces exist under `scenetest/scenes/` (see [reference](https://scenetest.msnook.xyz/reference/concurrent-and-classic.md)), but reach for them in this order:

1. **Markdown scenes** (`.spec.md`) — the default for nearly every spec.
2. **TypeScript scenes** — `scene()` from `@scenetest/scenes`. Same scene runtime, in TS, for custom setup/teardown or logic Markdown can't express.
3. **Playwright specs** — `test()` from `@scenetest/scenes` (NOT raw `@playwright/test`). Sequential await-driven model with scenetest's actor handles and selectors. Only for multi-actor flows with timing-sensitive logic the scene runtime can't express.

**Runtime checks** — scenetest's inline assertion functions `should()`, `failed()`, `serverCheck()` — live inside application code (components, mutation callbacks, effects) and report to the observer panel in dev. The Vite plugin strips them from production builds. They're a peer to scene specs, not a fallback. **Lean on them especially for mutation flows**: the scene asserts the user-visible outcome (`see toast-success`), while the inline check inside the mutation handler enforces the collection-state / client-server agreement that the old e2e tests were scraping from the DOM.

Scenetest drives Playwright under the hood, so `playwright` stays in `devDependencies` for the browser CLI (`playwright install chromium`). The `@playwright/test` framework and the old `e2e/` suite are gone — every browser test is a scene.

## Writing Scene Specs

Scene specs are markdown files in `scenetest/scenes/`. Each file contains one or more named scenes:

```markdown
# scene title (human-readable description)

cleanup: supabase.from('table').delete().eq('uid', '[learner.key]').eq('lang', 'spa')

learner:

- openTo /learn
- see decks-list-grid
- click deck-link
- up
- seeToast toast-success
```

**DSL commands:**

| Command    | Args           | Purpose                                                   |
| ---------- | -------------- | --------------------------------------------------------- |
| `openTo`   | path           | Navigate to URL                                           |
| `see`      | selector       | Assert element is visible                                 |
| `notSee`   | selector       | Assert element is NOT visible                             |
| `seeText`  | text           | Assert text is visible                                    |
| `seeToast` | selector       | Wait for a toast that the last action produced            |
| `click`    | selector       | Click element                                             |
| `typeInto` | selector value | Type text into input                                      |
| `up`       | (none)         | Wait two animation frames for the page to settle          |
| `login`    | (none)         | Macro: navigates to /login, fills email/password, submits |

**Selectors** resolve to `data-testid` attributes. For items inside lists, use space-separated selectors: `decks-list-grid hin deck-link` finds `[data-testid="deck-link"]` inside `[data-key="hin"]` inside `[data-testid="decks-list-grid"]`. See `scenetest/TEST_IDS.md` for the full registry.

**Template variables:**

- `[self.email]`, `[self.password]` — current actor's credentials
- `[actor.key]` — actor's UUID (e.g., `[learner.key]`, `[friend.key]`)
- `[team.lang]` — team's language code (e.g., `'kan'`)

**Actors** (defined in `scenetest/actors/default.ts`, and again for the second team in `scenetest/actors/team2.ts`):

- `visitor` — not logged in
- `new-user` — fresh account, needs onboarding
- `learner` — main test user with decks and data
- `friend` — secondary user for multi-actor flows
- `learner2`, `learner3` — additional test users
- `signed-out-learner`, `signed-out-new-user` — the same users as `learner` and `new-user`, but the browser starts signed out
- `disposable-user` — not seeded: a scene creates this user in `setup:` and deletes it in `cleanup:`

**An actor with an account starts signed in.** Each of these actors has `warmup: signedIn` (`scenetest/support/session.ts`). Once per run, the warmup gets a session from Supabase and saves it, and every later scene starts with that session in the browser. So a scene starts with `openTo`, not with `login`.

Use a `signed-out-` role and the `login` macro when the scene does one of these things:

- It tests the login form or a redirect to `/login`.
- It signs out. The scene then ends a session of its own, not the session that the other scenes of the run share.

Use `disposable-user` when the scene changes the password or the email address (`profile-credentials.spec.md`). A password change ends every other session of that user, so a `signed-out-` role does not protect the session that the other scenes share.

A value that differs between teams goes in the team's `tags` and reaches the scene as `[team.<tag>]`. A scene that names a language, a phrase id or a user directly passes for one team and fails for the other.

**Cleanup directives** run both before AND after the scene for idempotency. They execute Supabase JS expressions with the server client from `scenetest/config.ts`.

**Setup directives** run before the scene to pre-set state (e.g., `setup: supabase.from('user_deck').update(...)`). Use them when a scene requires non-default initial state.

**Custom macros** are defined in `scenetest/config.ts` via `defineMacro('name', [...steps])`. Use them as bare step names in specs.

**Adding test IDs to components**: Use `data-testid` for unique elements, `data-key` for list items (on the item element, with `data-testid` on the container), and `data-name`+`data-key` for items without a wrapper. Register new IDs in `scenetest/TEST_IDS.md`.

## Running scenes in parallel

scenetest runs scenes one after another. `scenetest/support/run-teams.mjs` starts one scenetest process per team, so the scenes of two teams run at the same time. A team owns its users and its languages (`scenetest/actors/`, `supabase/seeds/seed-2-team1.sql`, `seed-2-team2.sql`), so one team's scene does not see the rows of the other.

The script gives each team whole files, and merges the reports into one `report-<time>.json` in `scenetest/.reports`. Its options:

| Option            | Purpose                                                           |
| ----------------- | ----------------------------------------------------------------- |
| `--serve`         | If no app answers on port 5173, build the app and serve the build |
| `--no-build`      | With `--serve`, serve the build that `dist/` already holds        |
| `--workers <n>`   | Use at most n teams                                               |
| `--shard <i>/<n>` | Run the i-th of n shares of the files, for a CI matrix            |
| `--merge <dir>`   | Run nothing, and merge every report under the directory into one  |
| `--expect <n>`    | With `--merge`, fail unless the directory holds n reports         |

Every scene has to pass for both teams, because the script decides which team runs a file. To check one team, run `pnpm scene --team "Sunlo Team 2 (FR/ES/EU)" <file>`.

A served build is a production React build, so React does not render each component twice as the dev server's StrictMode does. An inline check in a render body runs about half as often there.

`serverCheck()` works only against the dev server. The check posts to `/__scenetest/run`, a route that the scenetest Vite plugin adds to the dev server and not to `vite preview`. No `serverCheck()` exists in `src/` today. If you add one, run the scenes against the dev server (`pnpm dev:local`, then `pnpm scene:ci`) until the plugin serves that route in preview.

## Scene Navigation

Navigate through the UI by clicking links and buttons, not by reloading the page. A full reload (e.g. `openTo` mid-scene) wipes the TanStack Router cache and forces a refetch of all data, which both slows the scene and hides cache-invalidation regressions. `openTo` is for the entry point only; after that, drive the actor through clicks.

```markdown
# ✅ Correct — preserves router cache

learner:

- openTo /learn
- click app-nav-menu nav-link--feed

# ❌ Wrong — full reload, refetches everything

learner:

- openTo /learn
- openTo /learn/hin/feed
```

## Use UI Semantics for Test Selectors

When writing tests, instead of using names or exact display text for the user, use testids like "affirm-community-norms-button", and add them into the markup as a cue that will help devs understand the purpose and expectations for the page they're working with.

```
		// Dialog should close and we should see the welcome content
		await expect(welcomeHeader).toBeVisible({ timeout: 5000 })

		// ✅🙌 using UI semantics
		await expect(page.getByTestId('sunlo-welcome-explainer')).toBeVisible()

		// ❌🙅 using exact page text
		await expect(page.getByText('What is Sunlo?')).toBeVisible()

```
