# state-atlas

A state atlas documents one state machine of an app and files every state it could conceivably be in under whatever keeps it out: a database constraint, a database rule, a guard in the app, or nothing at all. Then it sends every action from every state to a real Postgres and reports where the database disagrees with the document.

It is for working out what a feature does today, deciding what it should do, and seeing the distance between the two before any code changes.

## The loop

1. Write the feature's state machine as a small [Quint](https://quint-lang.org) spec, in `atlas/<feature>/`.
2. `atlas check` takes every action from every state of the spec, with each layer of defenses switched off, and classifies every state.
3. Write an adapter that can put the database into a state and perform each action as the person it belongs to.
4. `atlas hammer` runs every state and action against Postgres under row-level security.
5. `atlas view` opens the explorer. `atlas report` prints the findings.
6. To redesign, copy the feature to a second folder, change the spec to the design you want, and run it against the same database. Each disagreement is a piece of the refactor.

## Requirements

- Node 22.18 or later. The package runs its TypeScript directly.
- An exact Quint release, which the package depends on. `atlas check` runs the spec on Quint's own TypeScript evaluator, which it reaches through Quint's internal modules, so if another Quint is installed, `check` stops and names both versions.
- For `atlas check --cross-check` only, Java 17 or later:
  - On first use the cross-check downloads [Apalache](https://apalache-mc.org) 0.62.4 (about 190 MB) from its GitHub release into the package's own `node_modules/.cache/apalache/` and checks it against a pinned hash. Runs from any folder share that copy, and two first runs at once do not trip over each other. Quint compiles specs to TLA+ through Apalache, and TLC runs from Apalache's jar.
  - When a spec has changed since it was last compiled, the cross-check starts an Apalache server (`apalache-mc server`) on a free port and stops it when the command ends, including on SIGINT or SIGTERM. Apalache has no option to listen on one address, so for that time the server listens on every network interface of the machine. Compiled specs are kept in `atlas/.out/quint/`, so a run where no spec changed starts no server.
- A Postgres you can reset, for `hammer`. Every attempt runs inside a transaction that is rolled back. The races commit, so do not point it at a database you care about.

## Commands

```bash
atlas check [feature]    # take every action from every state, and classify every state
atlas hammer [feature]   # run every state and action against the database
atlas report [feature]   # print the findings
atlas run [feature]      # check, hammer, report
atlas view               # serve the explorer at http://localhost:4173
```

Without a feature name a command covers every folder in `atlas/` that has a `meta.json`. `--dir=` points at a different folder and `--port=` moves the explorer. `--cross-check` makes `check` and `run` also run the TLC model checker on each spec, and stop if TLC finds a different graph than the evaluator.

Generated files go to `atlas/.out/`. Each feature also gets a `results.json` beside its spec, which is small enough to commit and read in a diff. It folds in the observations of the last `hammer`, which stay in `atlas/.out/`, and a hash of the model it was folded with. When `check` runs without observations for the spec, as on a fresh checkout, it leaves a `results.json` that holds database findings as it is and says whether the model still matches; `hammer` brings it up to date.

## A feature folder

```
atlas/
  friends/
    Friends.qnt     the state machine
    meta.json       what the variables mean, the starting state, the invariants
    adapter.ts      how to stage a state and perform each action on the database
    results.json    written by the tool
```

### The spec

```quint
// Phrase requests: one request by A, the two people's upvotes on it, one
// comment on it by B, and one phrase link on that comment.
module Requests {
	// The defenses switched off for a run: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		req: str,
		upA: str,
		upB: str,
		count: str,
		com: str,
		link: str,
		kindB: str,
	}
	var s: State

	pure def Db(p: bool): bool = Off.contains("db") or p // row-level security, triggers, constraints
	pure def Tested(p: bool): bool = Off.contains("tested") or p // an app guard that a test covers
	pure def Untested(p: bool): bool = Off.contains("untested") or p // an app guard with no test

	// A phrase link needs its comment row.
	pure def linkNeedsComment(t: State): bool = t.com == "none" implies t.link == "none"
	val LinkNeedsComment = linkNeedsComment(s)

	pure def dbOk(t: State): bool = and { linkNeedsComment(t), ... }
	val DBOk = dbOk(s)

	// Store the next state, unless it breaks a constraint the tables enforce.
	action commit(t: State): bool = all {
		Off.contains("db") or dbOk(t),
		s' = t,
	}

	action UpvoteB = all {
		Db(s.kindB == "member"), // Guests cannot vote.
		Untested(s.req != "deleted"), // The upvote button is hidden on a removed request.
		commit({ ...s, upB: "on" }),
	}

	action DetachB = all {
		s.link == "live",
		s' = { ...s, link: "deleted" },
	}

	action Init = s' = { req: "none", upA: "none", upB: "none", count: "right", com: "none", link: "none", kindB: "guest" }
	action Next = any { UpvoteB, DetachB, ... }

	// A removed comment shows no phrases.
	val LinksDieWithComment = s.com == "deleted" implies s.link != "live"
}
```

A spec has:

- the constant `Off` and the three wrappers `Db`, `Tested` and `Untested`, as above;
- one record variable with a field for each entry of `dims` in `meta.json`, holding the values listed there, as `str` or `int`;
- `Init`, which gives the state `meta.json`'s `init` names, and `Next` as `any { A, B, … }`, naming each action without arguments. Each action is one kind of step. An action needs no condition of its own: its whole body can be one assignment, one `commit`, or a call to another action;
- every guard as a direct call to its wrapper, `Db(…)`, `Tested(…)` or `Untested(…)`. A guard may span lines. The `//` comment after it, on the line where it closes, is its description in the explorer. A guard inside a definition that an action calls counts as a guard of that action;
- `DBOk`, the conjunction of the constraints the tables enforce on their own, and a `val` for each constraint and invariant named in `meta.json`.

A condition without a wrapper is part of what the action means, such as "only a live link can be detached": it holds however the request is made.

Quint has no primed expressions, so an action cannot ask whether the state it produces satisfies the constraints. Instead each constraint is a function of a record, and an action that could break one builds the next state as a value and stores it through `commit`. The record also spares each action a line per unchanged variable: `{ ...s, upB: "on" }` keeps every other field. Actions that cannot break a constraint assign `s'` directly.

`Init` and each action give at most one next state: they use no `nondet`, no `oneOf`, and no `any { … }` of their own. Write each choice as an action of its own, listed in `Next`. `check` refuses a spec that breaks this, because the evaluator would follow one branch, chosen at random, where a model checker follows each.

Values are strings or integers, not sum types, because `check` numbers each state by the positions of its values in `meta.json`'s lists.

`check` parses and typechecks the spec with Quint, takes every action from every state of the lattice once for each set of layers switched off, and classifies every state of the lattice. A state that appears only when the untested guards are off is kept out by an untested guard, and so on down to the states no action reaches even with everything off.

### meta.json

| Field            | Meaning                                                                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `module`         | The spec's module name. The spec is `<module>.qnt`.                                                                                                                                                                                              |
| `title`, `label` | The full title, and a short name for the explorer's navigation.                                                                                                                                                                                  |
| `source`         | Where the rules were read from: the tables, views and policies. Stored in the model for reference.                                                                                                                                               |
| `dims`           | Each field of the state, its values in order, and what it stands for.                                                                                                                                                                            |
| `init`           | The starting state.                                                                                                                                                                                                                              |
| `constraints`    | Each conjunct of `DBOk`, with the SQL constraint it stands for.                                                                                                                                                                                  |
| `invariants`     | Properties that should hold in every reachable state, each with a sentence in plain words.                                                                                                                                                       |
| `guards`         | Required, and usually `{}`. A description of a guard, keyed `<Action>/<kind>` such as `UpvoteB/untested`, as `{ "says": …, "evidence": … }`. An entry replaces the guard's trailing comment, and the explorer shows `evidence` beside the guard. |
| `view`           | Which variables start on the explorer's four axes.                                                                                                                                                                                               |
| `replaces`       | For a redesign: the feature it would replace. The explorer shows the two side by side in numbers.                                                                                                                                                |
| `note`           | Shown under the explorer's controls. Say what was and was not observed.                                                                                                                                                                          |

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

## How it works

[ARCHITECTURE.md](./ARCHITECTURE.md) describes the stages, the files each one reads and writes, and the hashes that keep them in step.

## Limits

- The spec is a small model: two people, one row of each kind. It finds problems with the rules, not with volume.
- `hammer` talks to Postgres directly. It does not go through PostgREST, Realtime or the app's client code, so guards that live there count as app guards.
