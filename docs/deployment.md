# Deployment Strategy

Every piece of work lands on `main` as one commit, and merging to `main` deploys it. `main`'s log reads as a list of changes, each one a unit of knowledge and context, some larger than others.

A merge to `main` deploys two things, separately:

- **The app and its Worker.** Workers Builds builds `main` and runs `wrangler deploy`. See [Cloudflare](#cloudflare).
- **New migrations.** The Supabase GitHub integration applies them to the production database.

The two do not finish at the same moment. For a few seconds, the new app can run on the old schema, or the old app on the new schema. Every deploy accepts that skew, and the migration rules below keep it harmless where they can.

## Branches and merges

A pull request merges into its target branch, and its source branch decides how:

- **A work branch is squash-merged.** A feature, fix or chore branch becomes one commit in its target, `main` or a collecting branch. The squash absorbs the churn on the branch, so its own commits need no tidying. The commit takes the pull request's title and description.
- **A collecting branch keeps its commits.** A branch such as `develop` or `next-0.37` already holds one squashed commit per pull request. Merge it with a rebase, or with a merge commit when a rebase does not apply cleanly.
- **`main` is the last collecting branch.** Each commit on it is one pull request's work.

Most work needs no collecting branch: branch from `main`, open the pull request into `main`, and squash-merge it. Use a collecting branch only when landing the work one pull request at a time would cause problems for users, such as a migration that cannot be made additive, or changes that must deploy together while a person watches. Its merge into `main` is that deploy, at a time someone chooses.

**CI matches branch names by glob.** `.github/workflows/test.yaml` and `pr-checks.yaml` run for pull requests into `main`, `next` and `next-*`, and `test.yaml` also runs on pushes to `next` and `next-*`. Actions matches branch filters literally, so a collecting branch whose name the globs do not cover gets no CI. Update the workflows before you use a new name.

- **Never commit to `main` directly.** A version bump goes through a pull request too ([Releases](#releases)).
- **Keep a pull request to one change.** Split unrelated work into its own pull request. A fix found in review belongs in the same pull request as the change it fixes.
- **A change ships with its tests.** CI runs the typecheck, lint, unit tests and the scenetest suite on every pull request. Merge only when they are green. A scene that fails intermittently is a bug to fix, not a check to rerun.

The `sunlo-ship` skill (`.claude/skills/sunlo-ship/SKILL.md`) takes one open pull request through these rules: it reviews and fixes the pull request, waits for green CI, and merges it with its source branch's method. It never merges a migration into `main` and never lands a collecting branch; for those, it reports what a person must review instead.

## Pull requests with a migration

Merging into `main` applies the migration to production, so a person reviews it before that merge. A migration pull request into a collecting branch deploys nothing when it merges, so it can merge after its checks pass, and the person reviews the migrations once, when the collecting branch lands on `main`.

1. **Make the migration additive where you can.** An additive migration works with the app version before it and the one after it, so the skew does no harm. These changes are additive:
   - a new table, view, function or trigger
   - a new column that is nullable or has a default
   - a new index (on a large table, check how long the build locks it)
   - a looser constraint or a wider RLS policy

   These changes are not:
   - dropping or renaming a column, table or function
   - changing a column's type
   - adding `not null` or a tighter check constraint to a column the app writes
   - narrowing an RLS policy the app relies on

   Where you can, split one of these into two pull requests: first stop the app from using the old shape, then remove it. To rename a column, for example: add the new column and have the app write both and read the new one, then drop the old column in a later pull request. Where a split is not worth it, say in the description what breaks during the skew. If that would hurt users, use a collecting branch.

2. **The migration has a green preview database.** The `Supabase Preview` check applies the migration to the pull request's preview branch. The scenetest suite in CI replays every migration on a local Supabase.
3. **A person reviews the migration file**, and the regenerated `base.sql` and `src/types/supabase.ts` (`pnpm db-reset && pnpm types && pnpm schema`; see `docs/database.md`).
4. **New tables and columns have seed rows**, with dates relative to `current_date` (`docs/database.md`, "Seed Data Conventions"). `pnpm seeds:data` turns rows you created locally into seed SQL.
5. **The description says how to undo it**, or says that it cannot be undone because it deletes data. It also lists any step a person must do by hand after the merge, such as setting a role's password or running a backfill script.

## Releases

A release is a version number on `main`'s history. It is separate from collecting branches: cut one whenever enough has shipped to name, whether the work came straight to `main` or through a collecting branch.

1. The `sunlo-release-manager` skill bumps the version in `package.json` and writes a `v<version>` entry in `CHANGELOG.md` for every pull request since the last release tag. The bump lands like any other change, usually as a work branch into `main`. If a collecting branch is about to land, the bump can go on that branch instead.
2. Tag the commit that carries the bump: `git tag v<version>`. In Sunlo a tag has no side effects, because nothing builds or deploys from one, so an agent may push the tag.

The version does not gate anything: every pull request is already in production when it merges.

## Guidelines

- **Check the pull request's base before merging.** A pull request created from an old branch can still point somewhere it should not.
- **Ship UI fast, and take care with the database.** The care goes into each migration pull request. A collecting branch is for the rare deploy that an additive migration cannot make safe.

## Cloudflare

The web app runs on one Cloudflare Worker, `sunlo` (`wrangler.jsonc`, code in `worker/` and `.flue/`). `vite build` makes both halves of a version: the app in `dist/client` and the Worker in `dist/sunlo`, built by `@cloudflare/vite-plugin` with `@flue/vite`. So an app and an API from different commits never run together. The plugin also writes `.wrangler/deploy/config.json`, which points `wrangler deploy` and `wrangler preview` at the built Worker's config. Production and previews deploy through separate systems, so a broken preview setup cannot block a production deploy:

| Event        | Deployed by                                                       | Supabase project                                                | Result                                                                                                                                                                                                             |
| ------------ | ----------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Push to main | Workers Builds (Cloudflare's Git integration)                     | Production, from `wrangler.jsonc`                               | `wrangler deploy`: production serves the new version.                                                                                                                                                              |
| Pull request | `.github/workflows/cloudflare.yaml` → `scripts/cf-preview.sh`     | That PR's Supabase preview branch, or production if it has none | `wrangler preview --name <branch>`: a [Worker Preview](https://developers.cloudflare.com/workers/previews/) at `<branch>-sunlo.<subdomain>.workers.dev`, with its own Durable Objects. Production never serves it. |
| Push to main | Workers Builds, a second project for `sunlo-admin` (`apps/admin`) | Production, from its build variables                            | `wrangler deploy` of the admin app and its `/api` Worker at `admin.sunlo.app`.                                                                                                                                     |
| Other branch | Workers Builds, the `sunlo-admin` project                         | Production                                                      | A Worker Preview at `<branch>-sunlo-admin.<subdomain>.workers.dev`, from the `previews` block.                                                                                                                     |

The production Supabase URL and publishable key are in `wrangler.jsonc` `vars` (for the worker) and in the Workers Builds build variables (for Vite). Both are public. If one changes, change both.

For a PR, the workflow waits for the `Supabase Preview` check, then picks the Supabase project from its conclusion:

- **`success`:** the PR changed `supabase/`, so it has a preview branch. The workflow reads the branch's URL and publishable key with `supabase --experimental branches get <branch> -o env`.
- **`skipped`:** the PR changed nothing under `supabase/`. The workflow reads the production URL and publishable key from `wrangler.jsonc` `vars`. The preview is a different app on production data, as the old Vercel previews were, so anything a tester writes there is real.
- **Anything else** (the branch failed, or the check never finished in 15 minutes): no preview.

`scripts/cf-preview.sh` passes the URL and key to the Vite build and to the worker (`--var` replaces the production values in that version). It refuses a local Supabase URL.

### Setup

**Workers Builds (production).** In the Cloudflare dashboard, connect the repo to each Worker:

| Setting                                                                  | `sunlo`                                                                  | `sunlo-admin`                           |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------ | --------------------------------------- |
| Production branch                                                        | `main`                                                                   | `main`                                  |
| Root directory                                                           | `/`                                                                      | `apps/admin`                            |
| Build command                                                            | `pnpm build`                                                             | `pnpm build`                            |
| Deploy command                                                           | `npx wrangler deploy` (the default)                                      | `npx wrangler deploy` (the default)     |
| Build variables                                                          | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, matching `wrangler.jsonc` | None: its build reads `wrangler.jsonc`  |
| Secrets (Settings › Variables and Secrets)                               | None                                                                     | None; the database is Hyperdrive, below |
| Settings › Build › Branch control › "Builds for non-production branches" | Off. The GitHub workflow makes previews.                                 | On. Each branch gets a Worker Preview.  |

Workers Builds defaults to Node 24, which matches `engines`.

**The admin Worker's database connection.** `sunlo-admin` reads the database as `admin_reader`, a read-only role that the migration `20261023120000_admin_reader_role.sql` creates without a password. The Worker connects through a Hyperdrive config, never to Supabase directly: Supabase signs its database certificates with its own CA, which a Worker's TLS socket cannot verify, and from Cloudflare's network that handshake hangs instead of failing. After the pull request that carries the migration merges, three steps by hand, once per database:

1. In the Supabase SQL editor, set the password: `alter role admin_reader password '<a long random password>';`
2. Create the Hyperdrive config from `apps/admin`, with the direct connection string (Project Settings › Database › Connection string › Direct connection, port 5432, user `admin_reader`) and that password. Hyperdrive checks the credentials before it saves them, and prints the config's id:

   ```bash
   npx wrangler hyperdrive create sunlo-prod-admin-reader --connection-string="postgresql://admin_reader:<password>@db.<project-ref>.supabase.co:5432/postgres"
   ```

3. Put that id in `apps/admin/wrangler.jsonc` under `hyperdrive[0].id` and merge it. Workers Builds binds the config on the next deploy.

**The embedder's database connection.** The `embed-corpus-row` Edge Function writes `search_corpus` as `corpus_writer`, a role that the migration `20261106120000_corpus_writer_role.sql` creates without a password. It can read, insert and update that one table and nothing else. The function reads the source rows with the anon key. Until the role has a password and the function has its connection string, every call is skipped, so new and edited rows get no embedding. So do these steps right after the pull request that carries the migration merges:

1. Make a password that is safe inside a URL, such as `openssl rand -hex 32` (base64 output has `/` and `+`, which break the connection string in step 2). In the Supabase SQL editor, set it: `alter role corpus_writer password '<password>';`
2. Save the transaction pooler URL as an Edge Function secret (Project Settings › Database › Connection string › Transaction pooler, port 6543), with the user `corpus_writer.<project-ref>`:

   ```bash
   supabase secrets set --project-ref <project-ref> CORPUS_WRITER_DB_URL="postgresql://corpus_writer.<project-ref>:<password>@<pooler-host>:6543/postgres"
   ```

3. Delete the old `search` Edge Function, which the Worker's `/api/search` replaced. Removing its folder from the repo may not undeploy it:

   ```bash
   supabase functions delete search --project-ref <project-ref>
   ```

4. Run `scripts/backfill-search-corpus.ts --skip-existing` against production, to embed any rows written between the release and step 2.

Locally, run the same `alter role` with `scripts/db-native.sh psql` or `psql` against local Supabase. Then add `CORPUS_WRITER_DB_URL=postgresql://corpus_writer:<password>@supabase_db_sunlo-tanstack:5432/postgres` to `supabase/functions/.env`. That host is the database container's name, as the Edge Runtime container sees it. Preview branches get no password and no secret, so their embedder skips, as it already does without the Cloudflare keys.

The connection string lives in the Hyperdrive config, so the Worker needs no secret and the Workers Builds dashboard holds no database value. If Hyperdrive cannot reach the direct host, the session pooler (port 5432, user `admin_reader.<project-ref>`) works in its place. Local development uses the binding's `localConnectionString` against local Supabase: `apps/admin/README.md`, "Local development".

The crew agents run on Workers AI through the Worker's `AI` binding and need no secret of their own. Three optional secrets let the crew keep milestones and epics on GitHub as its own GitHub App; setup, including the previews' copy of the secrets, is in `apps/admin/README.md`, "GitHub: milestones and epics".

**GitHub (previews).** The workflow is off until `CLOUDFLARE_ACCOUNT_ID` is set. In the GitHub repo settings:

| Name                    | Kind     | Value                                                                |
| ----------------------- | -------- | -------------------------------------------------------------------- |
| `CLOUDFLARE_ACCOUNT_ID` | variable | The Cloudflare account that holds the `sunlo.app` zone.              |
| `CLOUDFLARE_API_TOKEN`  | secret   | A token with the "Edit Cloudflare Workers" template on that account. |
| `SUPABASE_PROJECT_ID`   | variable | Production project ref; the CLI looks up preview branches under it.  |
| `SUPABASE_ACCESS_TOKEN` | secret   | A Supabase personal access token.                                    |

Previews use `wrangler preview`, not `wrangler versions upload`, because Cloudflare makes no version URLs for a Worker with a Durable Object, and the coach is one. The `previews` block in `wrangler.jsonc` inherits nothing from the top level, so a new var or binding goes in both places; `vite.config.ts` copies Flue's agent bindings into it at build time.

Add the preview hostnames to Supabase Auth's redirect allow-list (`additional_redirect_urls` in `supabase/config.toml`) as `https://*-sunlo.<account-subdomain>.workers.dev/**`. Use the account's own subdomain, not a wildcard: anyone can create a `*.workers.dev` host. `config.toml` reaches the preview branches only. Previews on production data need the same pattern in the production project's Auth settings (Dashboard › Authentication › URL Configuration), or sign-in links there redirect to the wrong host.

Do not deploy either Worker to production by hand. A local build reads the root `.env`, which points at local Supabase.

### Moving sunlo.app from Vercel

Until the move, Vercel still serves `sunlo.app` and `middleware.ts` gives it the same Open Graph previews. To move:

1. Check the Worker at `sunlo.<account-subdomain>.workers.dev`.
2. Add `"routes": [{ "pattern": "sunlo.app", "custom_domain": true }]` to `wrangler.jsonc` and merge it to main.
3. Disconnect the Vercel project, then delete `vercel.json` and `middleware.ts`.

## Build Environment Footgun

**`.env` must be populated before any production build.** `src/lib/supabase-client.ts` throws when `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` are unset. A `vite build` with those vars missing does **not** error — instead the guard constant-folds to `if (true) throw`, the `createClient()` call below it becomes dead code, and the bundler silently tree-shakes out the **entire `@supabase/*` SDK (~640 KB)**. The build "succeeds" but ships without Supabase, and any bundle-size measurement is off by roughly a third. Always build with `.env` populated — dummy-but-truthy `VITE_*` values are enough, the build never connects — and sanity-check that large expected dependencies actually appear in `dist/client/` (e.g. `grep -l GoTrueClient dist/client/assets/*.js`). The same applies to any tooling that builds the app, including bundle analyzers.
