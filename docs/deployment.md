# Deployment

A merge to `main` deploys. This page describes how a change gets there and points to the documents that hold each procedure.

## What a merge to `main` deploys

- **The app and its Worker.** Workers Builds builds `main` and runs `wrangler deploy` for the `sunlo` Worker. One version holds both the app and its API.
- **New migrations.** The Supabase GitHub integration applies them to the production database.

The two do not finish at the same moment. For a few seconds, the new app can run on the old schema, or the old app on the new schema. An additive migration keeps that skew harmless (`docs/database.md`, "Migrations that deploy safely").

Every pull request also gets a Cloudflare preview. If the pull request changes `supabase/`, it also gets a Supabase preview branch, and its Cloudflare preview uses that branch. Every other preview runs against the production database, so anything a tester writes there is real.

## Branches

- **A feature branch** is named `<kind>/<topic>`, where the kind says what the work is: `feature`, `fix`, `refactor`, `ci`, `docs`, `chore`, `try`, etc. It is squash-merged into its target, so each commit on `main` is one pull request.
- **A collecting branch** is named `develop/<topic>`. Use one only when landing the work one pull request at a time would hurt users: a migration that cannot be additive, a change that would cause skew or downtime, or work that a person must test before it deploys. Feature branches are squash-merged into it. It lands on `main` with a rebase or a merge commit, never a squash, so `main` still holds one commit per pull request.
- **Nobody commits to `main` directly.** A version bump goes through a pull request too.

CI selects branches by glob (`.github/workflows/test.yaml` and `pr-checks.yaml`). A collecting branch whose name the globs do not match gets no CI.

## Pull requests

- **Keep a pull request to one change.** Split unrelated work into its own pull request. A fix found in review belongs in the pull request whose change it fixes. A pull request of miscellaneous fixes is sometimes right, but it is not the norm.
- **A change ships with its tests, seeds and docs.** CI runs the typecheck, lint, unit tests and the scenetest suite on every pull request. Merge only when they are green. A scene that fails intermittently is a bug to fix, not a check to rerun.
- **You may not need that test.** Building a feature often produces more tests than the merge needs. Unit tests are fast, and scenes are slow, so the more of a change that unit tests cover, the fewer cases its scenes must walk through.
- **A migration pull request** follows `docs/database.md`, "Migrations that deploy safely".
- **The description becomes the commit message on `main`**, because a squash merge takes the pull request's title and description. `.github/pull_request_template.md` lays out its sections.

## Releases

A release is a version bump and a `CHANGELOG.md` entry, which land on `main` as one commit, and a `v<version>` tag. The tag can go on a later commit, such as a last-minute fix. A release is not tied to a collecting branch. It gates nothing, because every pull request is in production when it merges.

## Where the procedures live

| Job                                                                         | Read                                            |
| --------------------------------------------------------------------------- | ----------------------------------------------- |
| Land one pull request, or prepare a collecting branch for its merge         | `.claude/skills/sunlo-ship/SKILL.md`            |
| Cut a release                                                               | `.claude/skills/sunlo-release-manager/SKILL.md` |
| Write a migration, its seeds, and the regenerated `base.sql` and types      | `docs/database.md`                              |
| Set up Workers Builds and the preview workflow, or upload a preview by hand | `worker/README.md`, "Deploying"                 |

## A build without `.env` drops Supabase

`src/lib/supabase-client.ts` throws when `VITE_SUPABASE_URL` or `VITE_SUPABASE_ANON_KEY` is unset. A `vite build` with those variables missing does not fail: the guard folds to `if (true) throw`, and the bundler removes the whole `@supabase/*` SDK (≈640 KB) as dead code. The build succeeds, the app cannot reach Supabase, and any bundle-size measurement is off by about a third.

Build with `.env` populated. Dummy values work, because the build never connects. Then check that the SDK is in the bundle: `grep -l GoTrueClient dist/client/assets/*.js`. The same applies to any tool that builds the app, such as a bundle analyzer.
