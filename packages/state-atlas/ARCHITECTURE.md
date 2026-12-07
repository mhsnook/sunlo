# state-atlas architecture

This file describes how the package turns a spec into results: the stages, the files each stage reads and writes, and the hashes that keep the files in step. The [README](./README.md) is the reference for using the tool. Read this file before you change the tool.

## Stages

```
 written by hand                generated, in atlas/.out/ (not committed)                committed
 ───────────────                ─────────────────────────────────────────                ─────────
 <Module>.qnt ──1. compile───► quint/<Module>.qnt.json   TLA+ text and Quint's IR
 meta.json ──────────┐                    │
                     ▼                    ▼
                  2. model check ──► tlc/<feature>/<run>/   one folder per TLC run
                                          │
                                          ▼
                                   <feature>.model.json ─────────────┐
                                          │                          │
 adapter.ts ─┐                            ▼                          ▼
 Postgres ───┴──── 3. hammer ──► <feature>.observed.json ──► 4. fold ──► <feature>.json ──┐
                                                                  │      index.json ──────┤
                                                                  └────► atlas/<feature>/results.json
                                                                                          │
                                                                 5. report, view ◄────────┘
```

| Command  | Stages it runs                               |
| -------- | -------------------------------------------- |
| `check`  | compile, model check, fold                   |
| `hammer` | hammer, fold                                 |
| `report` | report                                       |
| `run`    | check, hammer, report, one feature at a time |
| `view`   | serves the viewer; runs no stage             |

`bin/atlas.ts` treats every folder in `atlas/` that has a `meta.json` as a feature. It stops the Apalache server when the command ends, and on SIGINT or SIGTERM.

## Files

| Path, under `atlas/`           | Written by  | Read by                                  |
| ------------------------------ | ----------- | ---------------------------------------- |
| `<feature>/<Module>.qnt`       | you         | compile                                  |
| `<feature>/meta.json`          | you         | compile, model check                     |
| `<feature>/adapter.ts`         | you         | hammer                                   |
| `.out/quint/<Module>.qnt.json` | compile     | compile, as its cache                    |
| `.out/tlc/<feature>/<run>/`    | model check | TLC; kept afterwards for debugging       |
| `.out/<feature>.model.json`    | model check | hammer, fold, and the fold of a redesign |
| `.out/<feature>.observed.json` | hammer      | fold                                     |
| `.out/<feature>.json`          | fold        | report, viewer                           |
| `.out/index.json`              | fold        | viewer, serve                            |
| `<feature>/results.json`       | fold        | report, fold                             |

Only the hand-written files and `results.json` are committed.

### The state index

A state is a number. `meta.json`'s `dims` are the digits of a mixed-radix number, with the first dim as the most significant digit, and each value's position in its list is the digit. Changing the order of `dims` or of a dim's values renumbers every state, which invalidates every hash below.

Three places implement this encoding: `lib/lattice.ts`, the inline `indexOf` and `coord` in `lib/check.ts`, and the top of `viewer/app.js`. Change all three together.

### Edges

The model stores a graph as a flat array of triples, `[from, to, actionIndex, …]`, where `actionIndex` indexes `model.actions`. `check.ts` drops self-loops, removes duplicates and sorts the edges before it writes them, so a step that changes nothing is not an edge, and the order TLC found the edges in does not reach any hash.

## 1. Compile

`lib/quint.ts`, `lib/apalache.ts`, `lib/spec.ts`.

- `apalache.ts` downloads Apalache once into the package's `node_modules/.cache/apalache/<version>/` with `curl`, and checks the archive against a pinned SHA-256.
- If the cache entry for the spec is stale, `apalache.ts` starts `apalache-mc server` on a free port, and `quint.ts` runs `quint compile --target tlaplus` against it. `QUINT_HOME` points at an empty file, so Quint cannot download or start an Apalache of its own.
- Quint writes two things. Its stdout is the TLA+ module TLC runs. Its `--out` JSON is the IR.
- `quint.ts` reads three things from the IR:
  - The state: the one `var`, which must be a record of `str` and `int` fields.
  - The actions: the names `Next`'s `any { … }` lists, without arguments.
  - The guards of each action: every `Db`, `Tested` and `Untested` call the action reaches, following calls into the definitions it uses.
- The IR has no source text, so `guardTexts` reads each guard's expression and its trailing `//` comment from the `.qnt` file. It pairs the two lists by order: the compiler numbers an expression after its arguments, so sorting the IR calls by id matches sorting the source calls by closing parenthesis. If the two lists differ in length, or a pair's names do not match, the compile fails.
- `spec.ts` checks that the record's fields equal `meta.json`'s dims. Then it adds two TLA+ definitions for the model check: `Universe`, every state of the lattice, and `Frozen`, a step that changes nothing.

Quint and Apalache are pinned together, in `QUINT_VERSION` (`lib/quint.ts`) and `APALACHE` (`lib/apalache.ts`). Each Quint release expects one Apalache version.

## 2. Model check

`lib/check.ts`.

For each run, `check` writes three files into `.out/tlc/<feature>/<run>/`:

- `<Module>.tla`: the compiled spec.
- `Probe.tla`: it extends the spec and wraps each action as `AtlasStep_X == TRUE /\ X`. TLC labels a step with the innermost definition it expands, so the wrapper makes every edge carry its action's name.
- `Probe.cfg`: it sets `Off`, the initial predicate, the next-state relation and the invariants to check.

TLC runs from Apalache's jar with `-dump dot,actionlabels`, and `check` parses the resulting `graph.dot`. A run counts only if TLC exits 0, or 12 for a broken invariant, and leaves no states on its queue.

All runs start at once:

| Run          | `Off`                | Starts from        | Next     | Gives                                       |
| ------------ | -------------------- | ------------------ | -------- | ------------------------------------------- |
| `full`       | none                 | `Init`             | the spec | the reachable states; checks the invariants |
| `noUntested` | untested             | `Init`             | the spec | adds what untested guards keep out          |
| `noApp`      | tested, untested     | `Init`             | the spec | adds what tested guards keep out            |
| `noDb`       | db                   | `Init`             | the spec | shows which constraints carry load          |
| `nothing`    | db, tested, untested | `Init`             | the spec | everything any action reaches               |
| `universe`   | none                 | `Universe /\ DBOk` | the spec | every step from every legal state           |
| `universeDb` | tested, untested     | `Universe /\ DBOk` | the spec | every step the database alone allows        |
| `viol-<C>`   | none                 | `Universe /\ ~C`   | `Frozen` | the states that break constraint C          |
| `bad-<I>`    | none                 | `Universe /\ ~I`   | `Frozen` | the states that break invariant I           |

From these, `check` computes:

- **The class of each state.** The first rule that matches decides it: breaks a constraint → `db`; in `full` → `ok`, or `bad` if it breaks an invariant; in `noUntested` → `untested`; in `noApp` → `tested`; in `nothing` → `dbwall`; otherwise `nopath`.
- **Load-bearing constraints.** A `db` state is load-bearing when `noDb` reaches it.
- **Monotonicity.** Each weaker run must contain the stronger one. If one does not, the spec uses a guard non-monotonically, and `check` throws.
- **What each action touches.** Over the `universe` edges, an action writes a dim it changes, and reads a dim if changing only that dim changes what the action does.
- **Factors.** Dims that some action touches together are joined into one factor. `factorisationHolds` records whether the reachable set equals the product of its projections onto the factors.
- **Dead actions.** An action is dead when it fires in `noDb` and never in `full`; `check` lists the constraints its results would break.
- **Where each invariant breaks.** `brokenAt` is the first run of `full`, `noUntested`, `noApp`, `nothing` that reaches a state breaking it.

`check` deletes `<feature>.model.json` before it starts, so a failed check leaves no model behind for `hammer` or `fold` to read.

`cls` and `loadBearing` are strings with one digit per state. A class is a single digit, so the classes, including the `breach` class that fold adds, can number at most ten.

## 3. Hammer

`lib/hammer.ts`, `lib/catalog.ts`, `lib/session.ts`.

`hammer` reads from the model the dims, `total`, `dbViol`, `actions` and `universeDbEdges`. It imports `adapter.ts` directly, so the adapter runs as TypeScript under Node's type stripping.

Every attempt follows the same steps on one connection:

1. `begin`.
2. `adapter.stage` writes the state as the database owner, with triggers and foreign-key checks off (`session_replication_role = replica`).
3. `become` sets `request.jwt.claim.sub` and `request.jwt.claims`, then switches to the `authenticated` role.
4. `attempt` runs the statement inside a savepoint, so a refusal does not end the transaction.
5. `reset role`, then `adapter.read` reads the state back.
6. `rollback`.

The five passes:

1. Every adapter action from every state that breaks no constraint, compared with `universeDbEdges`. Each disagreement lands in one of three lists: `breaches` (the spec forbids the step, and the database accepted it), `overStrict` (the spec allows the step, and the database refused or ignored it), and `wrongTarget` (both allow the step, and they land in different states).
2. Every `offSpec` statement from every state. Each is expected to change nothing.
3. For each entry of `tables`, `catalog.ts` reads the table's columns from `pg_catalog` and tries each undeclared column with a value the app never sends, plus a hard delete.
4. The `probes`, each in its own rolled-back transaction.
5. The `races`, on connections of their own. Races commit.

The result is `<feature>.observed.json`, stamped with `specHash`.

## 4. Fold

`lib/fold.ts`.

`fold` reads the model, the observations if their `specHash` matches the model, and the model of the feature this one `replaces`, if there is one.

It builds a graph of what can really happen, starting from `init`. Its edges are the spec's `universeDbEdges`, plus every step the database accepted that the spec forbids or has no action for: breaches, `offSpec` changes, kept column writes, failed probes and failed races. A breadth-first search from `init` over this graph finds the states the database really reaches. Each one the model classed `dbwall`, `nopath` or `db` becomes `breach`, with the path to it as a recipe. A probe or race that starts from a state the search does not reach adds no path.

`fold` writes three files:

- `.out/<feature>.json`, for the viewer and `report`: the model without its two universe edge lists, plus the `breach` class, the finding cards, the recipes, and the refusal message of each refused attempt.
- `atlas/<feature>/results.json`: the counts, each invariant with what it relies on and how many really reached states break it, the database totals, the findings, and the attacks that held. It records `modelHash`.
- `.out/index.json`: every feature that has a model, with each redesign listed after the feature it replaces.

When there are no observations for the spec, as on a fresh checkout, and the committed `results.json` holds database findings, `fold` leaves `results.json` as it is. It prints "unchanged" when `modelHash` still matches, and "NOT updated" with the `hammer` command when it does not.

## 5. Report and view

- `lib/report.ts` reads `.out/<feature>.json` and `results.json`, and prints text.
- `lib/serve.ts` serves `viewer/index.html` and `viewer/app.js` from the package, and every `.json` path from `.out/`, on `127.0.0.1`.
- `viewer/app.js` draws the lattice with three.js, which it loads from jsdelivr through an import map. It places four dims on the x, y, z and w axes (`meta.json`'s `view`) and colours each cell by its class. To explain a state that a guard keeps out, it searches the weaker run's graph from `init`, and marks the first step the stronger run's graph does not have.

## Hashes

| Hash                         | Made from                                                | Stops                                                                        |
| ---------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| compile cache `key`          | the `.qnt` text, the Quint version, the Apalache version | a recompile when nothing changed                                             |
| `specHash` (`lib/hammer.ts`) | `dims`, `universeDbEdges`                                | old observations being folded into a spec whose database-level steps changed |
| `modelHash` (`lib/fold.ts`)  | everything `fold` reads from the model                   | a checkout with no observations overwriting committed database findings      |

The compile cache key covers only the spec's own file. A spec that imports another `.qnt` file would need that file's text in the key too.

## What each stage needs

| Stage       | Needs                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| compile     | Node, Java 17+, `curl` and `tar` and network access to github.com on first use, a local TCP port, a writable disk                                                              |
| model check | Node, Java 17+, child processes, a writable disk; memory for several JVMs at once                                                                                              |
| hammer      | Node, a TCP connection to a throwaway Postgres as a role that may set `session_replication_role`, with an `authenticated` role and an `auth.uid()` that reads the JWT settings |
| fold        | Node and the files above                                                                                                                                                       |
| report      | Node and the files above                                                                                                                                                       |
| view        | Node to serve; a browser with WebGPU or WebGL 2, and network access to jsdelivr                                                                                                |
