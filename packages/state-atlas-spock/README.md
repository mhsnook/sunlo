# state-atlas-spock

A second state atlas, built on [Spock](https://spock.leostera.dev/) instead of Quint. It checks each feature's Spock spec, reads every model's transition graph through `spock mcp`, and compares those graphs with the Quint atlas in `atlas/`. The two tools share no code. `cross` reads only the Quint atlas's output file, so if the two disagree, one of the specs or one of the checkers is wrong.

```bash
pnpm atlas-spock check [feature]   # model-check every model, then lint the spec
pnpm atlas-spock graph [feature]   # write atlas-spock/.out/<feature>.graph.json
pnpm atlas-spock cross [feature]   # graph, then compare with atlas/.out/<feature>.model.json
pnpm atlas-spock drive [feature]   # run the spec's test blocks against real code
pnpm atlas-spock run [feature]     # check, then cross
```

`cross` needs `pnpm atlas check` to have run first. `drive` needs the native Postgres from `scripts/db-native.sh reset`, or `ATLAS_DB` pointing at another database. Flags after the feature go to `spock test`, as `--seeds=5`.

## The Spock binary

The `spock-cli` package holds every platform's binary, ≈190 MB, so the workspace does not install it. On first use, `pnpm dlx` fetches spock 0.18.0 into its cache, and later runs reuse that copy. Set `SPOCK_BIN` to use another binary of the same version.

## A feature's spec

A feature is a folder `atlas-spock/<feature>/` with a spec `<feature>.spock`. `atlas-spock/friends/friends.spock` is the worked example. The spec follows these conventions:

- The state is one struct. Each field is an enum without fields, or a `Bool`.
- Three `Bool` constants switch the defenses off: `OFF_DB`, `OFF_TESTED` and `OFF_UNTESTED`. The guards wrap their conditions in `db(..)`, `tested(..)` or `untested(..)`, which pass when that layer is off.
- Five models set the layers: `full`, `no_untested`, `no_app`, `no_db` and `nothing`. Two more start from every state the database allows: `universe` (all layers on) and `universe_db` (the database only). `cross` compares these seven graphs with the Quint atlas's.
- Other models are free: an expected counterexample (`expect = invariant(..)`), or a model for a `test` block.

A `test` block with `mode = drive` runs a driver against Postgres. Spock resolves `entry` from `atlas-spock/`, where `spock.toml` is, so the friends driver is `entry = "friends/driver.ts"`. The driver reads one request per line on stdin (`reset`, `step`, `quit`) and answers with the state it observes in the database.

## What the tool reads from the spec

The Quint atlas keeps a hand-written `meta.json` beside each spec. This tool reads the same facts from Spock:

| Fact                            | Source                                                                |
| ------------------------------- | --------------------------------------------------------------------- |
| fields and their values         | `spock x types`                                                       |
| action names                    | `spock x types`                                                       |
| each model's initial states     | a session per lattice state: the push matches only an initial state   |
| each model's graph              | a session per lattice state on a generated model that starts anywhere |
| which layer blocks each action  | the five layer models' graphs, compared state by state                |
| invariants, and that they break | the models' `invariants` and `expect` lines, run by `spock check`     |
| actions that no state enables   | `spock lint` (`dead-action`)                                          |

Prose stays in the spec as comments: what a field means, what a guard protects, and where the rule lives in the schema.

## The graph file

`atlas-spock/.out/<feature>.graph.json` holds the fields (`dims`), the `actions`, and for each model its initial states, the number of states it reaches, and its edges. States are numbered in mixed radix with the first field as the most significant digit, and the edges are flat triples `[from, to, action index]` with self-loops dropped, the same encoding as the Quint atlas. `blocks` counts, for each action, the states in which each layer alone keeps it out. `dbAndApp` counts states where only removing both the database and the app lets it through.

## Limits

- The lattice takes enums without fields and `Bool` only.
- Reading a graph costs 7 MCP calls per lattice state per model, at ≈15 ms each with 32 in flight. Friends (16 states, 9 models) takes ≈4 s. A feature with 1,000 states and 9 models takes ≈60,000 calls, a few minutes.
- Spock names a step by the innermost action it reaches in tail position. If a spec routes its steps through a helper action, its edges carry the helper's name, and `cross` reports them as differences.
- `drive` covers the paths the model reaches from its initial state, with shrinking. It does not stage states the model cannot reach, try writes off the spec, probe undeclared columns, or race two writers. `atlas hammer` still does those.
