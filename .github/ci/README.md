# `.github/ci/`

The logic the workflows call, kept out of `.github/workflows/` on purpose.

GitHub refuses a push that changes `.github/workflows/` from a Claude session,
because the session's token has no `workflow` scope. A rule that lives in a
workflow file therefore needs a hand-carried patch every time it changes. A
rule that lives here does not, so the workflows stay thin and the logic they
call stays editable.

| File                       | Called by                  | Does                                                           |
| -------------------------- | -------------------------- | -------------------------------------------------------------- |
| `collect-static.sh`        | `pr-checks.yaml`           | Runs the typecheck, lint and format checks, and writes reports |
| `should-run-scenetest.mjs` | `test.yaml`, job `changes` | Prints `scenetest=run` or `scenetest=skip` for the job output  |

`should-run-scenetest.mjs` exports `decide()` as a pure function, tested in
`should-run-scenetest.test.mjs` under `pnpm test:unit`. To change what counts
as an inert diff, edit the `INERT` list at the top of it — no workflow change,
and no patch.

A workflow change that still has to go through the maintainer belongs in the
chat that produced it, as a diff they can read before applying. `*.gitignore`
ignores `*.patch`, so a patch file dropped in this directory is invisible to
`git add` and never reaches the branch.
