# Sunlo's state atlas

This folder holds Sunlo's state machines written as checked specs, one folder per feature, for the `state-atlas` workspace package (`packages/state-atlas/`). The package is generic: its README is the reference for the commands, the `meta.json` fields and the report classes, and its agent skill (`packages/state-atlas/skills/state-atlas/SKILL.md`) is the procedure for documenting one machine and then redesigning it. This file holds the facts about Sunlo that the skill leaves to the project.

## The machines and where their rules live

The machines are listed in `docs/state-machines.md`, one section each. Pick one that has no folder here yet and whose state lives in database rows. The review cursor, intros and the coach page are held only in the browser, so they have nothing to hammer.

- **The rows**: the tables in the section's "Storage" line.
- **The database's guards** are in `supabase/schemas/base.sql`: the `create policy … on "public"."<table>"` blocks, including restrictive ones; the triggers (`create or replace trigger … on "public"."<table>"`) and the functions they call; `check` and foreign-key constraints; unique indexes; the RPCs the client calls; and whether the table is in the `supabase_realtime` publication.
- **The statements the app sends** are in `onInsert` and `onUpdate` in `src/features/<domain>/collections.ts`, in `mutations.ts` and `hooks.ts`, and in `supabase.rpc(…)` or `.from(…)` calls in routes and components. `grep -rn "<table>\|<Collection>\.\(insert\|update\)" src` finds most of them.
- **Tests**: a guard is tested if a scene in `scenetest/scenes/` or a vitest `*.test.ts` checks it.

Intent is written down in three places: an unchecked **Ideal** item in `docs/state-machines.md` (not one that starts with "Decide", which is an open question), a rule in `docs/database.md`, or what the owner said. Anything else is a guess or a question for the owner.

The skill documents and proposes only. In this repository that means it changes nothing under `src/`, `supabase/`, `worker/` or `apps/`, and writes no migration or policy.

## People and rows

- A and B are the two `new-user` accounts in `supabase/seeds/seed-0-auth.sql`: `d4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8` and `2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8`.
- An admin, where a machine needs one, is the seeded admin `a0a0a0a0-1d1d-4a0a-8a0a-a0a0a0a0a0a0`. It is in `admin_user` but has no `user_profile` row, so it cannot own a row with a foreign key to `user_profile`.
- Each modelled row has a fixed uuid of the form `a71a5000-0000-4000-8000-000000000NNN` that no other feature uses. `requests` uses `001` to `004`, `playlists` `101` and `102`, `phrases` `201`, `translations` `301` to `303`, `read-receipts` `401` to `403`, `decks` `501` to `506`, `cards` `601` to `604`, `phrase-tags` `701` to `711` (the `-refactored` folders use the ranges of the machines they replace), `review-session` `901` to `913`, `comment-upvotes` `920` to `922`, `message-tags` `930` to `933`, `onboarding` `940` to `942`, `friends-refactored` `950`, `public-content` `960` to `963` and `links` `970` to `977`. The shared rule probes in `cross-table-rules.ts` move a row to `9ff` and back. The hundreds are nearly used up, so start a new feature at the next free ten above the highest number listed here, and add its range to this list.
- Foreign-key targets, such as a phrase and its language, come from the seeds.

## The throwaway database

```bash
npx --yes pnpm@12.23.0 install
scripts/db-native.sh reset                 # native Postgres 16 on 127.0.0.1:54399, database sunlo
npx --yes pnpm@12.23.0 atlas run friends   # baseline: 64/64 attempts match the spec
npx --yes pnpm@12.23.0 atlas run <feature> # check, hammer, report
```

The repository pins pnpm 12; `npx --yes pnpm@12.23.0` runs it where an older pnpm is installed. The adapters default to `postgresql://postgres@127.0.0.1:54399/sunlo`, and `ATLAS_DB` points them at another database.

The database is plain Postgres with Sunlo's schema, seeds and row-level security. It is not a Supabase stack: it has no PostgREST, GoTrue or Realtime. Say so wherever you report results. `docs/database.md` says `auth.uid()` returns null on this database. That holds until the claims are set: `hammer` sets `request.jwt.claim.sub` and `request.jwt.claims`, and the auth shim in `supabase/dev-native/` reads them, so the policies apply.

## Reproducing a finding by hand

Write the statement into a file and run it as the acting user:

```bash
scripts/db-native.sh psql -f repro.sql
```

```sql
begin;
select set_config('request.jwt.claim.sub', '<uid>', true),
	set_config('request.jwt.claims', '{"sub":"<uid>","role":"authenticated","is_anonymous":false}', true);
set local role authenticated;
-- the statement, then `reset role;` and a select to see what it did
rollback;
```

Both settings are needed: `auth.uid()` reads `request.jwt.claim.sub`.

## Before handing back

```bash
npx oxfmt atlas/<feature>
npx oxlint atlas
npx eslint atlas
npx tsc --noEmit -p atlas
```

Commit the feature folder with the `results.json` from a real `atlas run`. `atlas/.out/` is generated and ignored.

## The atlas in CI

Two workflows run the atlas. Each one runs on a pull request, and on a push to `main` or `develop/**`, only when the files it depends on change.

`State atlas cross-check` (`.github/workflows/atlas-cross-check.yaml`) runs every spec on TLC as well as on Quint's evaluator, and fails if the two find different state graphs. A difference means the evaluator read the spec wrongly. It runs when one of these changes, and needs Java but no database:

- a spec: `atlas/**/*.qnt` or `atlas/**/meta.json`
- the engine: `packages/state-atlas/lib/**`
- the Quint version: `packages/state-atlas/package.json`

`State atlas hammer` (`.github/workflows/atlas-hammer.yaml`) starts the throwaway database on Postgres 16, runs `atlas run`, and fails if any `results.json` differs from the committed one. A difference means the database now allows or refuses something it did not before, or a spec changed and its results were not re-run. It runs when `supabase/**`, `scripts/db-native.sh`, `atlas/**` or `packages/state-atlas/**` changes. The database is built from `supabase/schemas/base.sql`, not from the migrations, so a migration is tested only once `base.sql` holds it.

If the change is intended, commit the new results:

```bash
scripts/db-native.sh reset
npx --yes pnpm@12.23.0 atlas run
```

To run the cross-check locally, with Java 17 or later:

```bash
npx --yes pnpm@12.23.0 atlas check --cross-check
```

## The worked examples

- `friends`: a log the database validates.
- `requests` and `playlists`: soft-deleted rows, app-only guards and a counter. `playlists` was documented by following the skill.
- `phrases`, `translations` and `read-receipts`: flags that an RPC or an update policy guards, with a third person (an admin) who has no variable. `read-receipts` has no invariants, because the rules its section states are about which columns an update may change, so its findings come from the off-spec actions, the column probes and the probes.
- `decks`, `cards` and `phrase-tags`: a materialized view read back as a variable (`decks`), invariants taken from unchecked Ideal items (`cards`), and a partial unique index built into the variables (`phrase-tags`).
- `phrases-refactored`: a redesign. Its `adapter.ts` shows how a redesign reuses the adapter of the machine it replaces.
- `public-content` and `links`: one rule run against several tables. A `table` variable starts at `none` and an action picks the table, so the rule is written once and the adapter sends each table's own statement. Removing a request, a playlist, a comment, a phrase or a translation is `public-content`'s; removing a link or an upvote is `links`'; a deck's is `decks-refactored`'s. The redesigns of the features themselves leave removal out.
- `friends/Friends.qnt` is the shape to copy for a new spec, with `commit` as in the package README where the tables enforce constraints of their own. `playlists/adapter.ts` is the shape to copy for an adapter, and `friends/adapter.ts` has the `races` to copy.
