---
name: state-atlas
description: >
  Document one state machine of an app as a checked Quint spec in
  atlas/<feature> (spec, meta.json, adapter.ts, results.json), classify every
  state with TLC (atlas check), fire every action from every state at a
  throwaway Postgres under row-level security (atlas hammer), read the report
  (atlas report, atlas run, atlas view), and reproduce each finding by hand.
  When the intended design is written down, write it as a second spec in
  atlas/<feature>-refactored and list the disagreements as the refactor.
  Covers Db, Tested and Untested guard wrappers, DBOk and commit, offSpec
  statements, column probes, probes, races, the Adapter type, and porting a
  TLA+ spec to Quint. Documents and proposes only; never changes app code,
  schema or policies. Triggers:
  document a state machine, map the states of X, run the state atlas on X,
  what does the database allow for X, redesign X with a spec first.
type: core
library: state-atlas
library_version: '0.0.1'
---

# State atlas: document a state machine, then redesign it

Take one state machine of an app, write what it does today as a small [Quint](https://quint-lang.org) spec, run every action from every state against a real Postgres, and hand back the gaps. The package README (`node_modules/state-atlas/README.md`) is the reference for the commands, the `meta.json` fields and the report classes, and `lib/types.ts` holds the `Adapter` type.

The project that uses this package keeps its own notes on the atlas, normally `atlas/README.md`. Read them first. They say where the project lists its state machines, where their rules live, which people and row ids to use, how to start the throwaway database, how to reproduce a finding by hand, which checks to run before handing back, and which folders in `atlas/` are worked examples. Where this skill says "the project's notes", it means that file. If the project has no notes, ask for these facts rather than guessing them.

## Limits

This skill documents and proposes. It never changes the app's code, schema, migrations or policies, even for a finding it has proved. If the tool itself blocks you with a bug, fix it minimally in the package and report the change; do not rebuild the missing part inside an adapter.

Intent belongs to the owner. The spec of the current machine records what the code does. Where you need to know what the machine should do, use only what is written down in the places the project's notes name, or what the owner said. Anything else is an open question. Ask it, or record it in your report. An invariant or an `offSpec` intent you inferred from the code is a guess; say so in its text.

`hammer` commits during the races. Point it only at a throwaway database.

## Set-up

- Node 22.18 or later, and Java 17 or later on the PATH. `atlas check` downloads Apalache, which compiles Quint and carries TLC, on first use. While it compiles a changed spec it runs an Apalache server on a free port, listening on every network interface, and stops it when the command ends.
- A throwaway Postgres with the app's schema, seed data and row-level security. The project's notes say how to start and reset it. `ATLAS_DB` points the adapters at another database.
- Run `atlas run` on an existing feature first, as a baseline. The project's notes give the expected counts.

`hammer` performs each attempt as a person: it sets `request.jwt.claim.sub` and `request.jwt.claims` and switches to the `authenticated` role (`lib/session.ts`), so policies that read those claims apply. It talks to Postgres directly, not through an API layer such as PostgREST, so a guard that lives in such a layer counts as an app guard.

## 1. Choose a machine

Pick a machine from the project's list that `atlas/` does not cover yet, and whose state lives in database rows. A machine held only in the browser has nothing to hammer.

Find its rules:

- **The rows**: the tables that hold the machine, their status columns, `deleted` and `archived` flags, and who owns each row.
- **The database's guards**: row-level security policies on each table, including restrictive ones; triggers and the functions they call; `check` and foreign-key constraints; unique indexes; the functions (RPCs) the client calls; and whether the table is published for realtime.
- **The statements the app sends**: every insert, update, delete and function call the client makes on these tables.
- **The app's guards**: for each action, every screen that offers it, including a detail page reached by URL, and what hides or disables the control there. A select policy that hides a row from a person is not a write guard: if the write still goes through, it is an app guard.
- **Tests**: a guard is tested only if a test checks it. If the app offers the action in two places and the test covers one, the guard is untested.

The project's notes say where each of these lives in its code.

## 2. Size the model

Two people, A and B, and one row of each kind. Each variable is one row's state (`none`, `live`, `deleted`), an actor's kind (`guest`, `member`), or a derived fact such as whether a counter is right (`right`, `wrong`). When either person can own the row, put the owner in the value (`liveA`, `deletedB`). Leave out what no guard reads. The lattice is the product of the value counts; keep it under about a thousand states.

Decide for each statement whether it is a spec action or an `offSpec` one. If the app sends it as that person in some states and hides it in others, it is a spec action with an app guard. If the app never sends it as that person, such as a non-owner adding to someone else's list, it is `offSpec`, and its states appear only if the database lets it through.

## 3. Write the spec

Create `atlas/<feature>/<Module>.qnt` and `meta.json`, copying the shape of a worked example if the project has one. A machine whose tables enforce constraints needs the `commit` shape below, which the README's example also shows; a worked example without constraints will not have it. Keep to these:

- `const Off: Set[str]`, and the wrappers as pure definitions: `pure def Db(p: bool): bool = Off.contains("db") or p`, and the same for `Tested` and `Untested`.
- The state is one record variable, `var s: State`, with a field per entry of `dims` in `meta.json`. Each field is a `str` holding a short identifier, or an `int` for a small number.
- Each constraint is a pure function of a record, with a `val` of the same name in capitals for the current state: `pure def noGaps(t: State): bool` and `val NoGaps = noGaps(s)`. `dbOk(t)` is their conjunction and `val DBOk = dbOk(s)`. With no constraints, write `val DBOk = true` and no `commit`.
- `action commit(t: State): bool = all { Off.contains("db") or dbOk(t), s' = t }`. Every action that could produce rows breaking a constraint stores its next state through `commit`; the others assign `s'` directly.
- Write each guard as a call to its wrapper: `Db(cond), // What the refusal means.` The comment after the call, on the line where it closes, is the guard's description. End it with a full stop. A guard may span lines, and a guard in a helper an action calls counts for that action.
- `action Next = any { … }` names every action. An action must have conditions of its own: `atlas check` stops on one whose whole body only calls other actions.
- An `Init` action, and a `val` for each invariant.

```quint
pure def Db(p: bool): bool = Off.contains("db") or p
pure def Tested(p: bool): bool = Off.contains("tested") or p
pure def Untested(p: bool): bool = Off.contains("untested") or p

// Store the next state, unless it breaks a constraint the tables enforce.
action commit(t: State): bool = all {
	Off.contains("db") or dbOk(t),
	s' = t,
}

action UpvoteB = all {
	Db(s.kindB == "member"), // Guests cannot vote: the insert policy checks.
	Untested(s.pl != "deleted"), // The upvote button is hidden on a removed list.
	Set("none", "off").contains(s.upB),
	commit({ ...s, upB: "on" }),
}
```

Wrap each guard in what enforces it:

- `Db`: a policy, trigger, constraint or function enforces it. Name it in the comment.
- `Tested`: an app guard that a named test checks. Name the test in the comment or in `meta.json`'s `guards`.
- `Untested`: any other app guard. One written from reading the screens is a guess until the owner confirms it; say so in `meta.json`'s `note`.

A condition without a wrapper is part of what the action means, such as "only a live row can be removed": it holds however the request is made.

`meta.json` needs `module`, `title`, `label`, `source`, `init`, `dims` (every value, in order), `constraints` (one per conjunct of `DBOk`, with the SQL it stands for), `invariants`, `guards` (`{}` when every guard has a trailing comment), `view` and `note`. Run `atlas check <feature>` until it passes. Quint reports a mistake in the spec with its line and column.

## 4. Write the adapter

`atlas/<feature>/adapter.ts` default-exports an object that `satisfies Adapter` (`import type { Adapter } from 'state-atlas'`).

- **People and rows.** A and B are two existing users from the seed data; the project's notes name them. Give each modelled row a fixed uuid that no other feature uses, following the project's pattern, and take foreign-key targets from the seeds.
- `stage(db, st)` inserts the rows for one state inside `db.withoutTriggers`, so any state can be staged, including a wrong counter. Each trial runs in a transaction that is rolled back, so `stage` only inserts.
- `read(db, before)` reads the rows back into the variables. Throw when the database holds more rows than the model follows. If the app's statement lets the database choose an id (a function that takes none), find the row by its owner and a marker value such as a fixed title.
- `actions`: one entry per spec action, with the statement the app sends, as the person who sends it. `scope` returns false where the action means nothing in the model, such as inserting a row the model already has. Leave out actions that touch no table, such as signing up; `hammer` lists them as not attempted.
- `offSpec`: statements the app never sends, each with the intent it would break. Try these on every feature: restore each soft-deleted row, hard-delete each row, act on the other person's row, and write as a guest.
- `tables`: for each table, a row the actor may insert, a row they may update, and the columns the app sends. `hammer` reads the catalog and tries every other column.
- `probes`: multi-step sequences. Start each from a state the spec itself reaches, not one reached only through a breach.
- `races`: two connections at once; see the mistakes below.

## 5. Run and read

```bash
atlas run <feature>     # check, hammer, report
```

Run it through the project's package runner; the project's notes give the exact command.

`hammer` prints how many attempts match the spec, then one line per `offSpec` statement, writable column, probe and race. `report` prints the classes (README, "What the classes mean"), each invariant, then the findings, what only the app stops, and what held.

A full match on a first run proves only that the spec describes the database, because you wrote the spec from the database. The findings come from the other passes: an `offSpec` statement that changed state, a writable column, a probe or race marked `BREACHED`, states "reached on the real database anyway", and an invariant broken on the database.

A disagreement is a spec mistake, an adapter mistake or a real finding. Before you report one, reproduce it by hand as the acting user: in a transaction, set the same claims `hammer` sets, switch to the `authenticated` role, run the statement, switch back and select what it did, then roll back. The project's notes give the recipe for its database.

## Common mistakes

### An action that only calls another action

TLC names each step after the innermost action it runs. `action NoA = sayNo("A")` would make every step of `NoA` a step of `sayNo`, and `action NoBoth = NoA` would report `NoBoth`'s steps as `NoA`'s, so `atlas check` stops on an action whose whole body only calls other actions. Give the action a condition of its own, or write the helper's body into it. To share the work of building the next state, use a `pure def` that returns a record (see the port table below).

### Counting a select policy as a write guard

A policy that hides a row from a person does not stop that person writing to it. If the write goes through, the guard is in the app.

### Awaiting the second transaction of a race

Once the database takes a lock, a race that awaits the second transaction before committing the first waits forever. Start the late statement without awaiting it, wait about 300 ms, and commit the early one if the late one is still blocked. For two conflicting actions, the race held when exactly one of them was accepted.

### Treating a probe from an unreachable state as a path

A state counts as reached on the database only through a path of accepted steps from `init`. The tool works this out; a probe that starts from an unreachable state adds no path.

### Committing stale results

`results.json` folds in the observations of the last `hammer` in `atlas/.out/`, which is not committed. Observations from an older spec are dropped. Without observations, `atlas check` leaves a `results.json` that holds database findings as it is, and says whether the model still matches the one those findings were folded with. When it says the file was not updated, run `atlas hammer <feature>`, and commit the `results.json` it writes.

## 6. Redesign

Do this only when the intended behaviour of every action in the machine is written down or confirmed by the owner. A partial design encodes guesses for the rest.

1. Copy the folder to `atlas/<feature>-refactored/`, rename the module, and set `replaces` and `label` in `meta.json`.
2. Change the spec to the design: move guards to `Db`, add or remove actions.
3. Reuse the adapter: import `../<feature>/adapter.ts`, and move entries between `offSpec` and `actions`.
4. Run it against the same database. Every disagreement is an item of the refactor.

## Port a TLA+ spec to Quint

Specs written in TLA+ are still read until they are ported. A port changes the language and nothing else, so it is finished when `atlas check` gives the same model as before. It needs no database.

1. Run `atlas check <feature>` on the TLA+ spec with this version of the package. It must print `results.json unchanged`, or leave the file unchanged where the feature has no database findings, and `git diff --exit-code atlas/<feature>/results.json` must pass. If it says `results.json NOT updated`, the spec and the committed results already disagree: stop and say so.
2. Keep a copy of `atlas/.out/<feature>.model.json` as the reference.
3. Write `<Module>.qnt` beside the `.tla` file, then delete the `.tla` file. Keep the module, action, constraint and invariant names, the guards with their wrappers and comments, and the order of `Next`.

| TLA+                                       | Quint                                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `VARIABLES x, y` and `TypeOK`              | `type State = { x: str, y: str }` and `var s: State`                                                   |
| `x` in an expression                       | `s.x`                                                                                                  |
| `=`, `#`, `/\`, `\/`, `~`, `=>`            | `==`, `!=`, `and`, `or`, `not(…)`, `implies`                                                           |
| `x \in {"a", "b"}`                         | `Set("a", "b").contains(s.x)`                                                                          |
| `IF c THEN a ELSE b`                       | `if (c) a else b`                                                                                      |
| `CASE c1 -> a [] c2 -> b [] OTHER -> d`    | `if (c1) a else if (c2) b else d`                                                                      |
| `EXTENDS Naturals` and numbers in a helper | `int`                                                                                                  |
| `/\ x' = "v"` and `UNCHANGED <<y, z>>`     | `s' = { ...s, x: "v" }`                                                                                |
| `/\ … /\ Commit`                           | `commit({ ...s, x: "v" })`                                                                             |
| a helper that sets primed variables        | `pure def f(t: State, …): State = { ...t, x: … }`, stored with one `commit(f(s, …))` or `s' = f(s, …)` |
| `C == x = "none" => y = "none"`            | `pure def c(t: State): bool = …` and `val C = c(s)`                                                    |
| `DBOk == TRUE`, no `Commit`                | `val DBOk = true`, and actions assign `s'` directly                                                    |
| `\* comment` after a guard                 | `// comment` after the guard                                                                           |
| `Next == \/ A \/ B`                        | `action Next = any { A, B }`                                                                           |

A lowercased name can clash with a Quint built-in, such as `append`: Quint reports `[QNT101] Built-in name 'append' is redefined`. Pick another name for the `pure def`; the `val` in capitals keeps the name `meta.json` uses.

4. Run `atlas check <feature>`. The port is finished when it prints `results.json unchanged` (or, with no database findings, the file is unchanged), `git diff --exit-code atlas/<feature>/results.json` passes, and the model matches the reference in every field that describes states and steps:

```bash
node -e '
const [a, b] = process.argv.slice(1).map((f) => JSON.parse(require("fs").readFileSync(f, "utf8")))
for (const k of ["cls", "counts", "dbViol", "invViol", "universeEdges", "universeDbEdges", "graphs"])
	console.log(k, JSON.stringify(a[k]) === JSON.stringify(b[k]) ? "same" : "DIFFERS")
' reference.model.json atlas/.out/<feature>.model.json
```

`results.json` records a hash of everything it was folded from in the model, so `results.json unchanged` means the port would give the same findings from the same observations. If it prints `results.json NOT updated`, or the comparison differs, the port says something the TLA+ spec did not; find it before committing. Commit the `.qnt` file, the deleted `.tla` file and the unchanged `results.json` together.

## Hand back

Run the format, lint and type checks the project's notes name on `atlas/<feature>`.

- `atlas/<feature>/` with the spec, `meta.json`, `adapter.ts` and the `results.json` from a real `atlas run`. `atlas/.out/` is generated; keep it out of version control.
- A short report: the counts `atlas run` printed; confirmed findings, each reproduced by hand; guesses, such as each `Untested` guard and each inferred invariant; and the intent questions for the owner. Say what the database was (the adapter's `describe`) and what it lacks compared with production, such as an API layer in front of Postgres.
