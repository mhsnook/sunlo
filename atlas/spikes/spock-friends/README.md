# Spike: the friends machine in Spock

This folder ports `atlas/friends/Friends.qnt` to [Spock](https://spock.leostera.dev) 0.16.0 and compares the two. It asks three questions:

1. Does Spock find the same state graph as the atlas's Quint evaluator, for every set of defenses switched off?
2. Can Spock give the atlas its transition table (every action from every state) through a supported interface, so that `lib/quint.ts` no longer loads Quint's internal modules?
3. Can `spock trace` check a log of a real run?

The folder has no `meta.json`, so `atlas` commands skip it. Nothing outside this folder changed.

## Files

| File            | What it is                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `friends.spock` | The spec, with one model for each atlas run and one `table_*` model for each layer that starts from any of the 16 states |
| `compare.ts`    | Rebuilds every atlas graph from Spock and diffs it against `atlas/.out/friends.model.json`                               |
| `drive.ts`      | A random walk of friend actions by A and B against the throwaway database, written as NDJSON for `spock trace`           |
| `run.ndjson`    | The log of one 60-step walk (`node drive.ts 60 7`)                                                                       |

## Running it

```bash
npx --yes pnpm@12.23.0 --package=spock-cli@0.16.0 dlx spock check atlas/spikes/spock-friends/friends.spock

# Question 1: the graphs. Needs a Spock binary on SPOCK and a fresh atlas check.
npx --yes pnpm@12.23.0 atlas check friends
SPOCK=path/to/spock node atlas/spikes/spock-friends/compare.ts

# Question 3: a real run. Needs the throwaway database (atlas/README.md).
scripts/db-native.sh reset
node atlas/spikes/spock-friends/drive.ts 60 7 > run.ndjson
spock trace atlas/spikes/spock-friends/friends.spock run.ndjson --model table_full --require-actions yes_a,yes_b,no_a,no_b
```

## Results

### 1. The graphs match

`compare.ts` reads each layer's transition table from Spock, walks it the way `explore.ts` does, and compares the result with the atlas's runs:

| Run          | States | Edges | Same as the atlas |
| ------------ | ------ | ----- | ----------------- |
| `full`       | 9      | 20    | yes               |
| `noUntested` | 9      | 20    | yes               |
| `noApp`      | 9      | 20    | yes               |
| `noDb`       | 16     | 56    | yes               |
| `nothing`    | 16     | 56    | yes               |
| `universe`   | 16     | 36    | yes               |
| `universeDb` | 16     | 36    | yes               |

The distinct-state count from `spock check` agrees with every row. `GuestsStaySilent` holds on `full` and fails on the same 7 states in both tools. Without the database, Spock's shortest counterexample is `init → yes_a`.

To confirm that the comparison can fail, a mutant spec had `no_a` keep B's yes. The comparison reported 7 differences: one for each run, with the edges that changed. The state counts did not change (9 and 16), so a cross-check that compares only `spock check` counts would miss this bug. The edges have to be compared.

### 2. The transition table works, but it is slow

Spock has no command that prints a model's graph, and its Node packages (`spock-cli`, `vitest-spock`) start the binary as a child process. `compare.ts` reads the table with one `spock trace --json` call per state, action and layer: a two-line trace (the state, then the action) returns the next state, or exits 14 if the action is not enabled. For friends, that is 480 calls and ≈25 s.

Each call takes ≈50 ms, and nearly all of that is process start. The largest atlas feature, `requests`, has 972 states and 15 actions, which gives ≈73,000 calls and about an hour. So Spock cannot replace the Quint evaluator in `explore.ts` today, unless a later release can return many steps from one process.

### 3. A real run passes, and a forged one fails clearly

`drive.ts` sends the same inserts as `atlas/friends/adapter.ts`, as A and B under row-level security, and reads `friend_summary` after each step. All 60 steps were accepted, and `spock trace` matched all 61 states of the log. In a copy of the log with one forged line, it stopped at that line:

```
error: no behavior of table_full matches line 6 of forged.ndjson
the spec's State::no_a gives yes_b = No, and the line says yes_b = Yes
```

The run used the plain Postgres from `scripts/db-native.sh`, not a Supabase stack. The driver writes `kind_a` and `kind_b` as `Member` because both seeded accounts are members; it does not read them back. A walk in the browser (a scenetest scene that logs each step) would check the client code too. That needs the dev server and Supabase, which the spike did not have.

## Timings

These were measured once on a cloud container, not benchmarked.

| Command                                           | Time   |
| ------------------------------------------------- | ------ |
| `atlas check friends` (8 runs, with pnpm startup) | 4.9 s  |
| `spock check friends.spock` (14 models)           | 0.2 s  |
| `spock trace` of the 61-line log                  | 0.07 s |

## What this suggests

- **As a replacement for the TLC cross-check:** possible. Spock agreed with the atlas on every graph, and it needs no Java, Apalache download or server. The atlas would still need the edges, and reading them one trace at a time is too slow for the larger features.
- **As a replacement for the Quint evaluator:** not yet, for the same reason.
- **As a new check on the app:** promising. `spock trace` consumed a database log without changes, and its error names the field that diverged. A scene that logs friend actions from the browser would test the client against the same spec that the atlas tests the database against.
- **Cost of a port:** each spec would exist twice, in Quint and in Spock, unless the atlas moved to Spock completely. Spock is at 0.16, with breaking changes between minor versions.
