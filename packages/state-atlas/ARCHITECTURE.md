# state-atlas architecture

This file describes how the package turns a spec into results: the stages, the files each stage reads and writes, and the hashes that keep the files in step. The [README](./README.md) is the reference for using the tool. Read this file before you change the tool.

## Stages

```
 written by hand                generated, in atlas/.out/ (not committed)                committed
 ───────────────                ─────────────────────────────────────────                ─────────
 <Module>.qnt ──1. read──────► the state variable, actions and guards (in memory)
 meta.json ──────────┐                    │
                     ▼                    ▼
                  2. explore ────► quint/<feature>/off-*.qnt   one wrapper per set of layers off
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
| `check`  | read, explore, fold                          |
| `hammer` | hammer, fold                                 |
| `report` | report                                       |
| `run`    | check, hammer, report, one feature at a time |
| `view`   | serves the viewer; runs no stage             |

`bin/atlas.ts` treats every folder in `atlas/` that has a `meta.json` as a feature. With `--cross-check`, `check` also runs TLC after stage 2; see [The TLC cross-check](#the-tlc-cross-check). `bin/atlas.ts` stops the Apalache server that the cross-check starts when the command ends, and on SIGINT or SIGTERM.

## Files

| Path, under `atlas/`               | Written by  | Read by                                  |
| ---------------------------------- | ----------- | ---------------------------------------- |
| `<feature>/<Module>.qnt`           | you         | read, explore                            |
| `<feature>/meta.json`              | you         | read, explore                            |
| `<feature>/adapter.ts`             | you         | hammer                                   |
| `.out/quint/<feature>/off-*.qnt`   | explore     | explore                                  |
| `.out/<feature>.model.json`        | explore     | hammer, fold, and the fold of a redesign |
| `.out/<feature>.observed.json`     | hammer      | fold                                     |
| `.out/<feature>.json`              | fold        | report, viewer                           |
| `.out/index.json`                  | fold        | viewer, serve                            |
| `<feature>/results.json`           | fold        | report, fold                             |
| `.out/quint/<Module>.qnt.tla.json` | cross-check | cross-check, as its cache                |
| `.out/tlc/<feature>/<run>/`        | cross-check | TLC; kept afterwards for debugging       |

Only the hand-written files and `results.json` are committed.

### The state index

A state is a number. `meta.json`'s `dims` are the digits of a mixed-radix number, with the first dim as the most significant digit, and each value's position in its list is the digit. Changing the order of `dims` or of a dim's values renumbers every state, which invalidates every hash below.

Four places implement this encoding: `lib/lattice.ts`, which `explore.ts` and `hammer.ts` use; the inline `indexOf` and `coord` in `lib/check.ts`; `indexOf` in `lib/tlc.ts`; and the top of `viewer/app.js`. Change them together.

### Edges

The model stores a graph as a flat array of triples, `[from, to, actionIndex, …]`, where `actionIndex` indexes `model.actions`. A graph drops self-loops and holds each step once, sorted by source, target, then action name. So a step that changes nothing is not an edge, and the order a search found the edges in does not reach any hash.

## 1. Read

`lib/quint.ts`, `lib/spec.ts`.

`quint.ts` parses and typechecks the spec in the atlas's own process, with the `load`, `parse` and `typecheck` steps of Quint's CLI. Quint's public API includes neither these steps nor the evaluator that stage 2 uses, so `quint.ts` loads them from the package's `dist/src/`, and pins Quint to one exact release (`QUINT_VERSION`). A Quint upgrade has to pass the cross-check on every feature.

`quint.ts` reads three things from the IR:

- The state: the one `var`, which must be a record of `str` and `int` fields. A type alias such as `var s: State` resolves through the module's `typedef`.
- The actions: the names `Next`'s `any { … }` lists, without arguments.
- The guards of each action: every `Db`, `Tested` and `Untested` call the action reaches, following calls into the definitions it uses.

While it walks `Init` and each action, `quint.ts` refuses a `nondet`, a `oneOf` or an `any { … }`. Each of these lets an action give more than one next state. Quint's evaluator follows one of them, chosen at random, where a model checker follows each, so without the refusal the graphs would be wrong with no error.

The IR has no source text, so `guardTexts` reads each guard's expression and its trailing `//` comment from the `.qnt` file. It pairs the two lists by order: the parser numbers an expression after its arguments, so sorting the IR calls by id matches sorting the source calls by closing parenthesis. If the two lists differ in length, or a pair's names do not match, the read fails.

`spec.ts` checks that the record's fields equal `meta.json`'s dims, and that every value listed for an `int` field is an integer.

## 2. Explore

`lib/explore.ts`, `lib/quint.ts` (`stepper`), `lib/check.ts`.

`Off` is a constant, and Quint sets a constant only where one module imports another. So for each set of layers switched off, `stepper` writes a wrapper module, `.out/quint/<feature>/off-<layers>.qnt`, which imports the spec with `Off` set. Then it builds a Quint evaluator on the wrapper.

The evaluator takes one action from one state. `stepper` writes the state into the evaluator's variable register, evaluates the action, and reads the next state from the next-state register. Three details of Quint's evaluator matter here:

- Building an expression creates the variable registers it reads. `stepper` builds every expression once before it sets the first state, so that every register exists when the state is written.
- The evaluator caches the value of each nullary definition, such as an invariant, until the state changes through its own `shift`. `stepper` writes the state directly, so it clears those caches each time.
- Resetting the variables also clears the next state, so a disabled action leaves nothing behind for the next evaluation.

`explore.ts` evaluates every action from every state of the lattice, once for each of five sets of layers, and records each next state in a table, with -1 where the action is not enabled. An evaluation that fails, or gives a state outside the lattice, is an error only if a search below reaches its state, since TLC never evaluates an action from a state it does not reach. It also evaluates every constraint, every invariant and `DBOk` once per state, and checks that `Init` gives `meta.json`'s `init`. A breadth-first search over one table gives the same states and steps that TLC finds for the same `INIT` and `NEXT`:

| Run          | Layers off           | Starts from                    | Gives                                       |
| ------------ | -------------------- | ------------------------------ | ------------------------------------------- |
| `full`       | none                 | `init`                         | the reachable states; checks the invariants |
| `noUntested` | untested             | `init`                         | adds what untested guards keep out          |
| `noApp`      | tested, untested     | `init`                         | adds what tested guards keep out            |
| `noDb`       | db                   | `init`                         | shows which constraints carry load          |
| `nothing`    | db, tested, untested | `init`                         | everything any action reaches               |
| `universe`   | none                 | every state where `DBOk` holds | every step from every legal state           |
| `universeDb` | tested, untested     | every state where `DBOk` holds | every step the database alone allows        |
| `viol-<C>`   | none                 | no search                      | the states that break constraint C          |
| `bad-<I>`    | none                 | no search                      | the states that break invariant I           |

The largest lattice today has 972 states and 13 actions: about 63,000 evaluations, in about 2 seconds.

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

### The TLC cross-check

`lib/tlc.ts`, `lib/apalache.ts`.

`atlas check --cross-check` makes the same runs a second way, with the TLC model checker. It stops if any run differs from the evaluator's run in its states, its steps or its broken invariants. Use it after a Quint upgrade, or to confirm a spec of a new shape.

- `apalache.ts` downloads Apalache once into the package's `node_modules/.cache/apalache/<version>/` with `curl`, and checks the archive against a pinned SHA-256.
- If the cached TLA+ for the spec is stale, `apalache.ts` starts `apalache-mc server` on a free port, and `tlc.ts` runs `quint compile --target tlaplus` against it. `QUINT_HOME` points at an empty file, so Quint cannot download or start an Apalache of its own. `QUINT_VERSION` and `APALACHE` move together, because each Quint release expects one Apalache version.
- For each run, `tlc.ts` writes three files into `.out/tlc/<feature>/<run>/`:
  - `<Module>.tla`: the compiled spec.
  - `Probe.tla`: it extends the spec, defines `Universe` (every state of the lattice) and `Frozen` (a step that changes nothing), and wraps each action as `AtlasStep_X == TRUE /\ X`. TLC labels a step with the innermost definition it expands, so the wrapper makes every edge carry its action's name.
  - `Probe.cfg`: it sets `Off`, the initial predicate, the next-state relation and the invariants to check. The `viol-<C>` and `bad-<I>` runs start from `Universe /\ ~C` or `Universe /\ ~I`, and take only `Frozen` steps.
- TLC runs from Apalache's jar with `-dump dot,actionlabels`, and `tlc.ts` parses the resulting `graph.dot`. A run counts only if TLC exits 0, or 12 for a broken invariant, and leaves no states on its queue.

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
| cross-check cache `key`      | the `.qnt` text, the Quint version, the Apalache version | a recompile to TLA+ when nothing changed                                     |
| `specHash` (`lib/hammer.ts`) | `dims`, `universeDbEdges`                                | old observations being folded into a spec whose database-level steps changed |
| `modelHash` (`lib/fold.ts`)  | everything `fold` reads from the model                   | a checkout with no observations overwriting committed database findings      |

The cross-check's cache key covers only the spec's own file. A spec that imports another `.qnt` file would need that file's text in the key too.

## What each stage needs

| Stage       | Needs                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| read        | Node and the Quint package                                                                                                                                                     |
| explore     | Node, the Quint package, and a writable disk for the wrapper modules                                                                                                           |
| cross-check | Java 17+, child processes, a local TCP port, a writable disk, and memory for several JVMs at once; `curl`, `tar` and network access to github.com on first use                 |
| hammer      | Node, a TCP connection to a throwaway Postgres as a role that may set `session_replication_role`, with an `authenticated` role and an `auth.uid()` that reads the JWT settings |
| fold        | Node and the files above                                                                                                                                                       |
| report      | Node and the files above                                                                                                                                                       |
| view        | Node to serve; a browser with WebGPU or WebGL 2, and network access to jsdelivr                                                                                                |
