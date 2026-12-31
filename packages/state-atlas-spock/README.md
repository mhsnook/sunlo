# state-atlas-spock

A state atlas built on [Spock](https://spock.leostera.dev/). For each feature it checks the Spock spec, reads every model's transition graph through `spock mcp`, drives the spec against Postgres, and shows the graphs in a viewer. It shares no code with the Quint atlas in `atlas/`. `cross` reads only the Quint atlas's output file, so a difference between the two means one spec or one checker is wrong.

```bash
pnpm atlas-spock check [feature]   # model-check every model, lint the spec, check its format
pnpm atlas-spock graph [feature]   # write atlas-spock/.out/<feature>.graph.json
pnpm atlas-spock cross [feature]   # graph, then compare with atlas/.out/<feature>.model.json
pnpm atlas-spock drive [feature]   # run the spec's test blocks against real code
pnpm atlas-spock run [feature]     # check, then cross
pnpm atlas-spock view              # the viewer on every graph, at http://127.0.0.1:4174
```

`cross` needs `pnpm atlas check` to have run first. `drive` needs the native Postgres from `scripts/db-native.sh reset`, or `ATLAS_DB` pointing at another database. Flags after the feature go to `spock test`, as `--seeds=5`.

## The Spock binary

The `spock-cli` package holds every platform's binary, ≈190 MB, so the workspace does not install it. On first use, `pnpm dlx` fetches spock 0.18.0 into its cache, and later runs reuse that copy. Set `SPOCK_BIN` to use another binary of the same version.

## A feature's spec

A feature is a folder `atlas-spock/<feature>/` with a spec `<feature>.spock`. `atlas-spock/cards/cards.spock`, `atlas-spock/friends/friends.spock` and `atlas-spock/requests/requests.spock` are the worked examples. A spec follows these conventions:

- The state is one struct. Each field is an enum without fields, or a `Bool`.
- Three `Bool` constants switch the defenses off: `OFF_DB`, `OFF_TESTED` and `OFF_UNTESTED`. A guard wraps its condition in `db(..)`, `tested(..)` or `untested(..)`, which pass when that layer is off.
- `fn db_ok(self) -> Bool`, if the spec has one, is true in the states the tables' constraints allow. An action that the database checks after the write ends with `require db(next.db_ok()); next`. A spec without `db_ok` has no constraint that spans fields, and the database allows every state.
- An action ends with the next state, never with a call to a helper action. Spock names a step after the innermost action it reaches in tail position, so a step that ends in `self.commit(next)` is named `commit`.
- Five models set the layers: `full`, `no_untested`, `no_app`, `no_db` and `nothing`. `graph` adds two graphs that start from every state `db_ok` allows: `universe` follows `full`, and `universe_db` follows `no_app`. `cross` compares these seven with the Quint atlas. Do not name a model `universe` or `universe_db`.
- Each invariant is a `fn` of the state, listed in a model's `invariants`. A model whose invariant must break says so with `expect = invariant(..)`, as `no_db_splits_status` in cards does.
- Other models are free, such as a model for a `test` block.
- An enum value used in two types, such as `None`, needs its type name wherever the field's type does not settle it: `Row::None`.

A `test` block with `mode = drive` runs a driver against Postgres. Spock resolves `entry` from `atlas-spock/`, where `spock.toml` is, so the friends driver is `entry = "friends/driver.ts"`. The driver reads one request per line on stdin (`reset`, `step`, `quit`) and answers with the state it observes in the database.

## What the tool reads from the spec

There is no metadata file. The tool reads these facts from Spock:

| Fact                              | Source                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| fields and their values           | `spock x types`                                                                                                                             |
| action names                      | `spock x types`, for every model                                                                                                            |
| each model's starting states      | one session on a copy of the model that only stutters, so each step leads to a starting state                                               |
| each model's graph                | a session per state on a copy of the model that starts anywhere: every lattice state for a layer model, the states it reaches for any other |
| where each invariant breaks       | one session per lattice state on a model with a step for each state `fn`, enabled where the `fn` is true                                    |
| which states the database refuses | the same session, for `db_ok`                                                                                                               |
| which layer blocks each action    | the five layer models' graphs, compared state by state                                                                                      |
| that invariants hold or break     | `spock check`, against each model's `expect`                                                                                                |
| actions that no state enables     | `spock lint` (`dead-action`)                                                                                                                |

Prose stays in the spec as comments: what a field means, what a guard protects, and where the rule lives in the schema.

`graph` writes these added models into `atlas-spock/.out/<feature>.sweep.spock`.

## The graph file

`atlas-spock/.out/<feature>.graph.json` holds:

- `dims`, `actions`, `invariants` and `total`, the number of lattice states. States are numbered in mixed radix with the first field as the most significant digit.
- `broken`: for each state, a bitmask with bit _i_ set when `invariants[i]` is false there.
- `legal`: for each state, whether `db_ok` is true there, or `null` if the spec has no `db_ok`.
- `models`: for each model, and for `universe` and `universe_db`, its starting states (`init`), the states it reaches (`reached`), and its `edges` as flat triples `[from, to, action index]`, without self-loops.
- `blocks`: for each action, the number of states in which each layer alone keeps it out. `dbAndApp` counts the states where only removing both the database and the app lets it through. `blocks` is `null`, and `missingLayers` names the gaps, when the spec lacks one of the five layer models.

## The viewer

`view` lays each feature's lattice on a grid: the first fields number the columns and the rest the rows, split to keep the grid closest to square. A dot is a state, filled when the chosen model reaches it, red with `!` when it breaks an invariant, and a dashed square when the database refuses it. Pick a model above the graph. Click an invariant to light the states that break it, an action to light its steps, or a state to light its steps out. **Table** lists every state.

## Cost

A layer model costs 4 MCP calls per lattice state, and the state functions cost 4 more. Any other model costs 4 calls per state it reaches, and finding a model's starting states costs 3. One `spock mcp` process runs about 4 calls at once, so `graph` starts 4 and keeps 96 states in flight. The `spockd` daemon behind them holds at most 128 open sessions.

A call costs ≈1–3 ms, depending on the machine. On a 4-core cloud container, `run` takes ≈85 s for all three features: friends (16 states), cards (75 states) and requests (972 states, ≈24,000 calls).

## Limits

- The lattice takes enums without fields and `Bool` only.
- A session lists at most 256 steps. `graph` stops with an error if one state, or one model's set of starting states, reaches that.
- `drive` covers the paths the model reaches from its starting state, with shrinking. It does not stage states the model cannot reach, try writes off the spec, probe undeclared columns, or race two writers. `atlas hammer` in the Quint atlas still does those.
