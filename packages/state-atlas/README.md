# state-atlas

A state atlas documents one state machine of an app and files every state it could conceivably be in under whatever keeps it out: a database constraint, a database rule, a guard in the app, or nothing at all. Then it sends every action from every state to a real Postgres and reports where the database disagrees with the document.

It is for working out what a feature does today, deciding what it should do, and seeing the distance between the two before any code changes.

## The loop

1. Write the feature's state machine as a small spec in TLA+ or Quint, in `atlas/<feature>/`.
2. `atlas check` runs the TLC model checker and classifies every state.
3. Write an adapter that can put the database into a state and perform each action as the person it belongs to.
4. `atlas hammer` runs every state and action against Postgres under row-level security.
5. `atlas view` opens the explorer. `atlas report` prints the findings.
6. To redesign, copy the feature to a second folder, change the spec to the design you want, and run it against the same database. Each disagreement is a piece of the refactor.

## Requirements

- Node 22.18 or later. The package runs its TypeScript directly.
- Java, for TLC: 11 or newer for TLA+ specs, 17 or newer for Quint specs. For a TLA+ spec the TLC jar is downloaded once into `node_modules/.cache/tla2tools/` and checked against a pinned hash. Set `ATLAS_TLC_JAR` to use your own.
- For Quint specs, nothing beyond the package's own dependency on [Quint](https://quint-lang.org). Quint compiles a spec to TLA+ through Apalache, which it downloads from GitHub into `~/.quint/` (or `$QUINT_HOME`) the first time. Each compile starts an Apalache server on port 8822 and stops it when the compile finishes; if a server is already listening on that port, Quint uses it instead. TLC then runs from Apalache's jar, which carries the Apalache modules the compiled spec extends.
- A Postgres you can reset, for `hammer`. Every attempt runs inside a transaction that is rolled back. The races commit, so do not point it at a database you care about.

## Commands

```bash
atlas check [feature]    # model-check the spec and classify every state
atlas hammer [feature]   # run every state and action against the database
atlas report [feature]   # print the findings
atlas run [feature]      # check, hammer, report
atlas view               # serve the explorer at http://localhost:4173
```

Without a feature name a command covers every folder in `atlas/` that has a `meta.json`. `--dir=` points at a different folder and `--port=` moves the explorer.

Generated files go to `atlas/.out/`. Each feature also gets a `results.json` beside its spec, which is small enough to commit and read in a diff.

## A feature folder

```
atlas/
  friends/
    Friends.tla     the state machine, in TLA+ (or Friends.qnt, in Quint; not both)
    meta.json       what the variables mean, the starting state, the invariants
    adapter.ts      how to stage a state and perform each action on the database
    results.json    written by the tool
```

### The spec

Whatever the language, a spec has:

- a constant `Off`, the set of defenses switched off for a run: a subset of `"db"`, `"tested"` and `"untested"`;
- one state variable per entry of `dims` in `meta.json`, or one record variable with a field per entry, holding the values listed there as strings;
- `Init` and `Next`, where `Next` is a disjunction of named actions, each of which becomes an edge label;
- every guard wrapped in `Db`, `Tested` or `Untested`, one guard per line, with an optional trailing comment that the explorer shows as its description;
- `DBOk`, the conjunction of the constraints the tables enforce on their own, plus a definition for each constraint and invariant named in `meta.json`.

`check` runs the spec several times with different layers switched off. A state that appears only when the untested guards are off is kept out by an untested guard, and so on down to the states no action reaches even with everything off.

#### TLA+

```tla
CONSTANT Off
VARIABLES req, upA, upB, count, com, link, kindB

Db(p)       == "db" \in Off \/ p        \* row-level security, triggers, constraints
Tested(p)   == "tested" \in Off \/ p    \* an app guard that a test covers
Untested(p) == "untested" \in Off \/ p  \* an app guard with no test

Commit == "db" \in Off \/ DBOk'

UpvoteB ==
    /\ Db(kindB = "member")     \* Guests cannot vote.
    /\ Untested(req # "deleted") \* The upvote button is hidden on a removed request.
    /\ upB' = "on"
    /\ UNCHANGED <<req, upA, count, com, link, kindB>>
    /\ Commit
```

`Commit` reads every primed variable, so it is the last conjunct of an action. Actions that cannot break a constraint leave it out.

#### Quint

Quint has no primed expressions, so an action cannot ask whether the state it produces satisfies `DBOk'`. Instead the state lives in one record variable, each constraint is a function of a record, and an action that could break one builds the next state as a value and stores it through `commit`:

```quint
const Off: Set[str]

type State = { req: str, upA: str, upB: str, count: str, com: str, link: str, kindB: str }
var s: State

pure def Db(p: bool): bool = Off.contains("db") or p
pure def Tested(p: bool): bool = Off.contains("tested") or p
pure def Untested(p: bool): bool = Off.contains("untested") or p

pure def linkNeedsComment(t: State): bool = t.com == "none" implies t.link == "none"
val LinkNeedsComment = linkNeedsComment(s)
pure def dbOk(t: State): bool = and { linkNeedsComment(t), ... }
val DBOk = dbOk(s)

// Store the next state, unless it breaks a constraint the tables enforce.
action commit(t: State): bool = all {
	s' = t,
	Off.contains("db") or dbOk(t),
}

action UpvoteB = all {
	Db(s.kindB == "member"), // Guests cannot vote.
	Untested(s.req != "deleted"), // The upvote button is hidden on a removed request.
	commit({ ...s, upB: "on" }),
}
```

`commit` assigns before it checks, as `Commit` comes last in TLA+. Either order gives the same states, but checking first makes TLC report each step twice when the database layer is off, so the edge lists differ from the TLA+ form. The record also spares each action a line per unchanged variable: `{ ...s, upB: "on" }` keeps every other field.

`check` compiles the spec with `quint compile --target tlaplus` and runs TLC on the result. Compiling takes a few seconds per feature, most of it starting Apalache. Values are strings, not sum types, because `check` reads states out of TLC's output and matches them against `meta.json`.

### meta.json

| Field            | Meaning                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| `module`         | The spec's module name. The spec is `<module>.tla` or `<module>.qnt`.                             |
| `title`, `label` | The full title, and a short name for the explorer's navigation.                                   |
| `dims`           | Each variable, its values in order, and what it stands for.                                       |
| `init`           | The starting state.                                                                               |
| `constraints`    | Each conjunct of `DBOk`, with the SQL constraint it stands for.                                   |
| `invariants`     | Properties that should hold in every reachable state, each with a sentence in plain words.        |
| `view`           | Which variables start on the explorer's four axes.                                                |
| `replaces`       | For a redesign: the feature it would replace. The explorer shows the two side by side in numbers. |
| `note`           | Shown under the explorer's controls. Say what was and was not observed.                           |

### The adapter

```ts
import type { Adapter } from 'state-atlas'

export default {
	database: process.env.ATLAS_DB ?? 'postgresql://postgres@127.0.0.1:5432/app',
	describe: 'Postgres 16, schema and seeds, row-level security on',
	stage: async (db, state) => {}, // put the rows into this state, as the owner
	read: async (db, before) => before, // read the state back out of the rows
	actions: {}, // one entry per action of the spec: who performs it, and the statement
	offSpec: {}, // statements the app never sends, with the intent each one would break
	tables: [], // tables whose undeclared columns should be probed
	probes: [], // hand-written sequences
	races: async () => [],
} satisfies Adapter
```

`hammer` runs five passes:

1. Every action of the spec from every state the tables can hold, compared with what the spec says the database allows.
2. Every `offSpec` statement from every state. Each is expected to change nothing.
3. For each table in `tables`, every column no action declares, with a value the app never sends, plus a hard delete. The columns come from the Postgres catalog.
4. The `probes`.
5. The `races`, on separate connections.

A state the spec calls unreachable is marked as reached on the database only when a path of accepted steps leads to it from the starting state.

## What the classes mean

| Class                        | Kept out by                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------- |
| Reachable                    | Nothing. The spec walks here.                                                                     |
| Breaks an invariant          | Nothing, and it should be.                                                                        |
| Untested app guard           | A guard in the app that no test covers.                                                           |
| Tested app guard             | A guard in the app with a test.                                                                   |
| Database wall                | The row is legal, but the database refuses every step that leads to it.                           |
| No path                      | No action produces it, even with every guard off. This rests on the spec listing every code path. |
| Rejected by the database     | It breaks a constraint.                                                                           |
| Reached on the real database | The spec says unreachable, and `hammer` got there.                                                |

## Limits

- The spec is a small model: two people, one row of each kind. It finds problems with the rules, not with volume.
- `hammer` talks to Postgres directly. It does not go through PostgREST, Realtime or the app's client code, so guards that live there count as app guards.
