---
name: Sunlo State Atlas
description: 'Document one Sunlo state machine as a checked spec in atlas/<feature>, run it against a throwaway Postgres, and report where the database, the app and the intended design disagree. When the intended design is written down, write it as a second spec and list the disagreements as the refactor. Documents and proposes only; never changes app code, schema or policies. Triggers: atlas the playlists machine, document a state machine, map the states of X, run the state atlas on X, what does the database allow for X, redesign X with a spec first.'
version: 1.0.0
---

# Sunlo State Atlas

Take one machine from `docs/state-machines.md`, write what it does today as a small TLA+ spec, run every action from every state against a real Postgres, and hand back the gaps. The tool is `packages/state-atlas/`; its README is the reference for the commands, the `meta.json` fields and the report classes. The folders in `atlas/` are worked examples: `friends` is a log the database validates, `requests` and `playlists` have soft-deleted rows, app-only guards and a counter, and the two `-refactored` folders are redesigns.

## Limits

This skill documents and proposes. It never changes code under `src/`, `supabase/`, `worker/` or `apps/`, and never writes a migration or a policy, even for a finding it has proved. If the engine in `packages/state-atlas/` blocks you with a bug, fix it minimally and report the change; do not rebuild the missing part inside an adapter.

Intent belongs to the owner. The spec of the current machine records what the code does. Where you need to know what the machine should do, use only what is written down: an unchecked **Ideal** item in `docs/state-machines.md` (not one that starts with "Decide"), a rule in `docs/database.md`, or what the owner said. Anything else is an open question. Ask it, or record it in your report. An invariant or an `offSpec` intent you inferred from the code is a guess; say so in its text.

`hammer` commits during the races. Only point it at the throwaway database below.

## Set-up

```bash
npx --yes pnpm@12.23.0 install
scripts/db-native.sh reset                 # native Postgres 16 on 127.0.0.1:54399, database sunlo
npx --yes pnpm@12.23.0 atlas run friends   # baseline: 4440/4440 attempts match the spec
```

The database is plain Postgres with Sunlo's schema, seeds and row-level security. It has no PostgREST, GoTrue or Realtime; say so wherever you report results. `docs/database.md` says `auth.uid()` returns null on this database. That holds until the claims are set: `hammer` sets `request.jwt.claim.sub` and `request.jwt.claims`, so the policies apply. `ATLAS_DB` points the adapters at another database. Java must be on the PATH; `atlas check` downloads the TLC jar on first use.

## 1. Choose a machine

Pick a section of `docs/state-machines.md` that `atlas/` does not cover yet, and whose state lives in database rows. A machine held only in the browser (the review cursor, intros, the coach page) has nothing to hammer.

Find its rules:

- **The rows**: the tables in the section's "Storage" line, their status columns, `deleted` and `archived` flags, and who owns each row (its `uid`).
- **The database's guards**, in `supabase/schemas/base.sql`: the `create policy … on "public"."<table>"` blocks, including restrictive ones; the triggers (`create or replace trigger … on "public"."<table>"`) and the functions they call; `check` and foreign-key constraints; unique indexes; the RPCs the client calls; and whether the table is in the `supabase_realtime` publication.
- **The statements the app sends**: `onInsert` and `onUpdate` in `src/features/<domain>/collections.ts`, `mutations.ts`, `hooks.ts`, and `supabase.rpc(…)` or `.from(…)` calls in routes and components (`grep -rn "<table>\|<Collection>\.\(insert\|update\)" src`).
- **The app's guards**: for each action, every screen that offers it, including a detail route reached by URL, and what hides or disables the control there. A select policy that hides a row from a person is not a write guard: if the write still goes through, it is an app guard.
- **Tests**: a guard is tested only if a scene in `scenetest/scenes/` or a vitest `*.test.ts` checks it. If the app offers the action in two places and the test covers one, the guard is untested.

## 2. Size the model

Two people, A and B, and one row of each kind. Each variable is one row's state (`none`, `live`, `deleted`), an actor's kind (`guest`, `member`), or a derived fact such as whether a counter is right (`right`, `wrong`). When either person can own the row, put the owner in the value (`liveA`, `deletedB`), as `friends` does. Leave out what no guard reads. The lattice is the product of the value counts; keep it under about a thousand states.

Decide for each statement whether it is a spec action or an `offSpec` one. If the app sends it as that person in some states and hides it in others, it is a spec action with an app guard. If the app never sends it as that person, such as a non-owner adding to someone else's playlist, it is `offSpec`, and its states appear only if the database lets it through.

## 3. Write the spec

Create `atlas/<feature>/<Module>.tla` and `meta.json`, copying the shape of `atlas/playlists/Playlists.tla`. `atlas check` reads the spec with regular expressions, so keep to these:

- `CONSTANT Off`; the wrappers `Db(p)`, `Tested(p)`, `Untested(p)`; `DBOk` as a conjunction of named constraints; `Commit == "db" \in Off \/ DBOk'`; a `TypeOK`; an `Init`.
- Each action starts with `Name ==` on its own line and ends at the first blank line, so no blank lines inside one.
- One guard per line: `/\ Db(cond)  \* What the refusal means.` The trailing comment is the guard's description. End it with a full stop: a comment that ends in `)` is read as part of the condition.
- `Next ==` lists the action names and nothing else, and a line of dashes (`----`) follows it before the invariants.
- Every value is a bare identifier, written as a string.
- End every action that could produce rows breaking `DBOk` with `/\ Commit`.

Wrap each guard in what enforces it:

- `Db`: a policy, trigger, constraint or RPC enforces it. Name it in the comment.
- `Tested`: an app guard that a named test checks. Name the test in the comment or in `meta.json`'s `guards`.
- `Untested`: any other app guard. One written from reading the screens is a guess until the owner confirms it; say so in `meta.json`'s `note`.

A conjunct without a wrapper is part of what the action means, such as "only a live row can be removed": it holds however the request is made.

`meta.json` needs `module`, `title`, `label`, `source`, `init`, `dims` (every value, in order), `constraints` (one per conjunct of `DBOk`, with the SQL it stands for), `invariants`, `guards` (`{}` when every guard has a trailing comment), `view` and `note`. Run `atlas check <feature>` until it passes.

## 4. Write the adapter

`atlas/<feature>/adapter.ts` exports an `Adapter` (`packages/state-atlas/lib/types.ts`); copy the shape of `atlas/playlists/adapter.ts`.

- **People and rows.** A and B are the seed users `d4e5f6a7-b8c9-4d0e-a1f2-b3c4d5e6f7a8` and `2e4e5f6a-7b8c-4d0e-a1f2-b3c4d5e6f7a8` (`supabase/seeds/seed-0-auth.sql`, the two `new-user` accounts). Give each modelled row a fixed uuid of the form `a71a5000-0000-4000-8000-000000000NNN` that no other feature uses, and take foreign-key targets, such as a phrase and its language, from the seeds.
- `stage(db, st)` inserts the rows for one state inside `db.withoutTriggers`, so any state can be staged, including a wrong counter. Each trial runs in a transaction that is rolled back, so `stage` only inserts.
- `read(db, before)` reads the rows back into the variables. Throw when the database holds more rows than the model follows. If the app's statement lets the database choose an id (an RPC that takes none), find the row by its owner and a marker value such as a fixed title.
- `actions`: one entry per spec action, with the statement the app sends, as the person who sends it. `scope` returns false where the action means nothing in the model, such as inserting a row the model already has. Leave out actions that touch no table, such as signing up; `hammer` lists them as not attempted.
- `offSpec`: statements the app never sends, each with the intent it would break. Try these on every feature: restore each soft-deleted row, hard-delete each row, act on the other person's row, and write as a guest.
- `tables`: for each table, a row the actor may insert, a row they may update, and the columns the app sends. `hammer` reads the catalog and tries every other column.
- `probes`: multi-step sequences. Start each from a state the spec itself reaches, not one reached only through a breach.
- `races`: two connections at once; see the traps below.

## 5. Run and read

```bash
npx --yes pnpm@12.23.0 atlas run <feature>     # check, hammer, report
```

`hammer` prints how many attempts match the spec, then one line per `offSpec` statement, writable column, probe and race. `report` prints the classes (README, "What the classes mean"), each invariant, then the findings, what only the app stops, and what held.

A full match on a first run proves only that the spec describes the database, because you wrote the spec from the database. The findings come from the other passes: an `offSpec` statement that changed state, a writable column, a probe or race marked `BREACHED`, states "reached on the real database anyway", and an invariant broken on the database.

A disagreement is a spec mistake, an adapter mistake or a real finding. Before you report one, reproduce it by hand as the acting user:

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

## Traps

- A race must not await the second transaction before committing the first: once the database takes a lock, the harness waits forever. Start the late statement without awaiting it, wait about 300 ms, and commit the early one if the late one is still blocked (`races` in `atlas/friends/adapter.ts`). For two conflicting actions, the race held when exactly one of them was accepted.
- A state counts as reached on the database only through a path of accepted steps from `init`. The tool does this; a probe that starts from an unreachable state adds no path.
- Results from an older spec are dropped. Run `atlas run` again after any change to the spec, and commit the `results.json` it writes.

## 6. Redesign

Do this only when the intended behaviour of every action in the machine is written down or confirmed by the owner. A partial design encodes guesses for the rest.

1. Copy the folder to `atlas/<feature>-refactored/`, rename the module, and set `replaces` and `label` in `meta.json`.
2. Change the spec to the design: move guards to `Db`, add or remove actions.
3. Reuse the adapter: import `../<feature>/adapter.ts`, and move entries between `offSpec` and `actions` (`atlas/requests-refactored/adapter.ts`).
4. Run it against the same database. Every disagreement is an item of the refactor.

## Hand back

Before you finish, run `npx oxfmt atlas/<feature>`, `npx oxlint atlas`, `npx eslint atlas` and `npx tsc --noEmit -p atlas`.

- `atlas/<feature>/` with the spec, `meta.json`, `adapter.ts` and the `results.json` from a real `atlas run`. `atlas/.out/` is generated and ignored.
- A short report: the counts `atlas run` printed; confirmed findings, each reproduced by hand; guesses, such as each `Untested` guard and each inferred invariant; and the intent questions for the owner. Say the database was plain Postgres, not a Supabase stack.
