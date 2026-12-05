# state-atlas

A state atlas documents one state machine of an app and files every state it could conceivably be in under whatever keeps it out: a database constraint, a database rule, a guard in the app, or nothing at all. Then it sends every action from every state to a real Postgres and reports where the database disagrees with the document.

It is for working out what a feature does today, deciding what it should do, and seeing the distance between the two before any code changes.

## The loop

1. Write the feature's state machine as a small TLA+ spec, in `atlas/<feature>/`.
2. `atlas check` runs the TLC model checker and classifies every state.
3. Write an adapter that can put the database into a state and perform each action as the person it belongs to.
4. `atlas hammer` runs every state and action against Postgres under row-level security.
5. `atlas view` opens the explorer. `atlas report` prints the findings.
6. To redesign, copy the feature to a second folder, change the spec to the design you want, and run it against the same database. Each disagreement is a piece of the refactor.

## Requirements

- Node 22.18 or later. The package runs its TypeScript directly.
- Java, for TLC. The TLC jar is downloaded once into `node_modules/.cache/tla2tools/` and checked against a pinned hash. Set `ATLAS_TLC_JAR` to use your own.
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
    Friends.tla     the state machine
    meta.json       what the variables mean, the starting state, the invariants
    adapter.ts      how to stage a state and perform each action on the database
    results.json    written by the tool
```

### The spec

A spec declares `CONSTANT Off` and wraps each guard in the layer that enforces it:

```tla
Db(p)       == "db" \in Off \/ p        \* row-level security, triggers, constraints
Tested(p)   == "tested" \in Off \/ p    \* an app guard that a test covers
Untested(p) == "untested" \in Off \/ p  \* an app guard with no test

Commit == "db" \in Off \/ DBOk'

UpvoteB ==
    /\ Db(kindB = "member")     \* Guests cannot vote.
    /\ Untested(req # "deleted") \* The upvote button is hidden on a removed request.
    /\ upB' = "on"
    /\ Commit
```

`DBOk` is the conjunction of the constraints the tables enforce on their own. A trailing `\*` comment on a guard is shown as its description.

`check` runs the spec several times with different layers switched off. A state that appears only when the untested guards are off is kept out by an untested guard, and so on down to the states no action reaches even with everything off.

### meta.json

| Field            | Meaning                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| `module`         | The TLA+ module name.                                                                             |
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

## Agent skill

The package ships an [Agent Skill](https://agentskills.io) at `skills/state-atlas/SKILL.md`: the procedure for documenting one machine with this tool, reading the results, and writing a redesign as a second spec. It follows the TanStack Intent layout, so `npx @tanstack/intent@latest list` finds it in a project that depends on this package, and `npx @tanstack/intent@latest install` maps it to a task in the project's agent config. The skill expects the project to keep its own notes in `atlas/README.md`: where its machines are listed, which users and row ids to use, and how to start its throwaway database.

## Limits

- The spec is a small model: two people, one row of each kind. It finds problems with the rules, not with volume.
- `hammer` talks to Postgres directly. It does not go through PostgREST, Realtime or the app's client code, so guards that live there count as app guards.
- Specs are TLA+ only for now.
