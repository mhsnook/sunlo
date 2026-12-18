# Sunlo worker

One Cloudflare Worker serves the whole web app. Each deployed version holds the Vite build of the app (`dist/client`) as static assets plus the Worker (`dist/sunlo`), so an app and an API from different commits never run together. The config is the root `wrangler.jsonc`.

The Vite build makes both. `@flue/vite` and `@cloudflare/vite-plugin` (`vite.config.ts`) build the Worker from `.flue/app.ts`, which mounts the coach agent and then this folder's routes (`index.ts`). The Worker only runs for the paths in `run_worker_first`. Every other request is a static file, with `index.html` as the fallback for app routes.

| Path                   | Code                                                 | Does                                                                                       |
| ---------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `/api/coach/agent/:id` | `.flue/agents/coach.ts`, through Flue's agent router | The coach's conversations: send a message, read the conversation, stream it live.          |
| `/api/*`               | `api.ts` (a [Hono](https://hono.dev) app)            | The API: `POST /api/extract-phrase` and `POST /api/search`.                                |
| `/learn/*`             | `og.ts`                                              | Serves an HTML page with Open Graph tags to social crawlers, and the app to everyone else. |

`POST /api/extract-phrase` reads the text in one image with a Workers AI vision model and returns phrases with transliteration and translation. It uses the `AI` and `EXTRACT_LIMITER` bindings.

`POST /api/search` ranks phrases, requests and playlists by meaning (`search.ts`). A text query is embedded with `@cf/baai/bge-m3` and compared with `search_corpus`. An anchor query averages the stored vectors of the given entities in the database, with no model call. When the model call fails, as it does in `pnpm dev:local`, the closest spellings (trigram) become the anchors. It reads Supabase with the anon key, and uses the `AI` and `SEARCH_LIMITER` bindings. The coach calls the same code in-process (`matchCorpus`).

The coach is a [Flue](https://flueframework.com) agent: one Durable Object per conversation (`FlueCoachAgent`), which keeps the conversation and runs the model and the library tools. Its design is in `src/features/coach/docs.md`.

## Auth

Every `/api` route except `/api/search` requires the `Authorization: Bearer <access token>` header from a signed-in Sunlo session (`requireUser` in `auth.ts`). The worker checks it with `supabase.auth.getClaims()`, which verifies the signature against the project's JWKS, and requires `role = 'authenticated'`, so the public anon key is rejected. `requireUser` also refuses a user who signed in anonymously (403); only the coach's routes take one, through `requireSession`. The app calls `/api` on its own origin, so the API has no CORS.

`/api/search` is open to signed-out visitors, because the search page works without signing in. It reads the token with the same check (`signedInUser`) only to choose a rate-limit key: the user id when one is signed in, and the client IP (`cf-connecting-ip`) otherwise.

Flue's agent router has no auth of its own. `requireOwnConversation` (`coach-access.ts`) runs after `requireSession` on the coach's routes and refuses a conversation id whose uid is not the caller's.

## Configuration

| Name                  | Kind    | Set in                                      | Purpose                                                       |
| --------------------- | ------- | ------------------------------------------- | ------------------------------------------------------------- |
| `SUPABASE_URL`        | var     | `wrangler.jsonc`; `--var` on previews       | Project to verify tokens against and read previews from.      |
| `SUPABASE_ANON_KEY`   | var     | `wrangler.jsonc`; `--var` on previews       | Public (publishable) key for the Supabase client.             |
| `PHOTO_EXTRACT_MODEL` | var     | `wrangler.jsonc`                            | Workers AI model id for `/api/extract-phrase`.                |
| `EXTRACT_LIMITER`     | binding | `wrangler.jsonc`                            | 10 requests per user per minute.                              |
| `COACH_MODEL`         | var     | `wrangler.jsonc`; `mock/coach` in mock mode | Workers AI model id for the coach; needs function calling.    |
| `AI_GATEWAY_ID`       | var     | `wrangler.jsonc`                            | AI Gateway every model call goes through (`sunlo-app`).       |
| `COACH_LIMITER`       | binding | `wrangler.jsonc`                            | 20 messages to the coach per user per minute.                 |
| `SEARCH_LIMITER`      | binding | `wrangler.jsonc`                            | 120 searches per minute per user, or per IP when signed out.  |
| `FLUE_COACH_AGENT`    | binding | generated by `@flue/vite`                   | The coach's Durable Object namespace. Never write it by hand. |

`wrangler.jsonc` holds the production Supabase values. `scripts/cf-preview.sh` replaces them on a preview version with the values its Vite build used, so a preview's app and worker use the same Supabase project. They are vars, not secrets, because a preview version can need different values from production, and both are public.

A new Flue agent also needs an entry in `wrangler.jsonc` `migrations`, which are append-only once deployed.

`VITE_PHOTO_EXTRACT_USE_MOCK=true` makes the app return canned results without calling the worker. `VITE_COACH_USE_MOCK=true` runs the coach agent on the scripted model in `.flue/coach/mock.ts`. `pnpm dev:local`, `pnpm build:test` and `pnpm build:scenes` set both.

## Local development

```bash
pnpm dev         # the app and the Worker, http://localhost:5173
pnpm dev:local   # the same, with mocks and without remote bindings
```

The Worker runs inside the Vite dev server, so the app calls `/api` on its own origin there too. In dev the Worker takes `SUPABASE_URL` and `SUPABASE_ANON_KEY` from the app's `VITE_SUPABASE_*` values, so it checks tokens against the project the app signs in to.

The `AI` binding always runs remotely, so `pnpm dev` needs `wrangler login`, or `CLOUDFLARE_API_TOKEN` in a non-interactive shell. `pnpm dev:local` sets `SUNLO_REMOTE_BINDINGS=false` and starts without it; requests that reach a real model then fail.

`worker/worker-configuration.d.ts` is generated by `wrangler types` on `pnpm install` and is not committed. Run `pnpm install` again after changing `wrangler.jsonc`. Both the generator and `vite.config.ts` set `CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false`, so wrangler ignores the root `.env`, which holds names the worker must not see.

## Deploying

Production and previews deploy through separate systems, so a broken preview setup cannot block a production deploy. `@cloudflare/vite-plugin` writes `.wrangler/deploy/config.json`, which points `wrangler deploy` and `wrangler preview` at the built Worker's config.

| Event        | Deployed by                                                   | Supabase project                                                | Result                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Push to main | Workers Builds (Cloudflare's Git integration)                 | Production, from `wrangler.jsonc`                               | `wrangler deploy`: production serves the new version.                                                                                                                                          |
| Pull request | `.github/workflows/cloudflare.yaml` → `scripts/cf-preview.sh` | That PR's Supabase preview branch, or production if it has none | `wrangler preview --name <branch>`: a [Worker Preview](https://developers.cloudflare.com/workers/previews/) at `<branch>.sunlo.app`, with its own Durable Objects. Production never serves it. |

The production Supabase URL and publishable key are in `wrangler.jsonc` `vars` (for the Worker) and in the Workers Builds build variables (for Vite). Both are public. If one changes, change both.

For a PR, the workflow waits for the `Supabase Preview` check, then picks the Supabase project from its conclusion:

- **`success`:** the PR changed `supabase/`, so it has a preview branch. The workflow reads the branch's URL and publishable key with `supabase --experimental branches get <branch> -o env`.
- **`skipped`:** the PR changed nothing under `supabase/`. The workflow reads the production URL and publishable key from `wrangler.jsonc` `vars`. The preview is a different app on production data, so anything a tester writes there is real.
- **Anything else** (the branch failed, or the check did not finish in 15 minutes): no preview.

`scripts/cf-preview.sh` passes the URL and key to the Vite build and to the Worker (`--var` replaces the production values in that version). It refuses a local Supabase URL, and checks that the bundle contains the Supabase SDK and the target URL before it uploads.

Previews use `wrangler preview`, not `wrangler versions upload`, because Cloudflare makes no version URLs for a Worker with a Durable Object, and the coach is one. The `previews` block in `wrangler.jsonc` inherits nothing from the top level, so a new var or binding goes in both places; `vite.config.ts` copies Flue's agent bindings into it at build time.

Do not deploy to production by hand. A local build reads the root `.env`, which points at local Supabase.

To upload a preview by hand, set the Supabase values in the shell first: the branch's, or the production values from `wrangler.jsonc`.

```bash
VITE_SUPABASE_URL=https://<branch-ref>.supabase.co VITE_SUPABASE_ANON_KEY=... pnpm worker:preview <branch>
```

### Setup

**Workers Builds (production).** In the Cloudflare dashboard, connect the repo to the `sunlo` Worker:

| Setting                                                                  | Value                                                                    |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Production branch                                                        | `main`                                                                   |
| Root directory                                                           | `/`                                                                      |
| Build command                                                            | `pnpm build`                                                             |
| Deploy command                                                           | `npx wrangler deploy` (the default)                                      |
| Build variables                                                          | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, matching `wrangler.jsonc` |
| Secrets (Settings › Variables and Secrets)                               | None                                                                     |
| Settings › Build › Branch control › "Builds for non-production branches" | Off. The GitHub workflow makes previews.                                 |

Workers Builds defaults to Node 24, which matches `engines`.

**GitHub (previews).** The workflow is off until `CLOUDFLARE_ACCOUNT_ID` is set. In the GitHub repo settings:

| Name                    | Kind     | Value                                                                |
| ----------------------- | -------- | -------------------------------------------------------------------- |
| `CLOUDFLARE_ACCOUNT_ID` | variable | The Cloudflare account that holds the `sunlo.app` zone.              |
| `CLOUDFLARE_API_TOKEN`  | secret   | A token with the "Edit Cloudflare Workers" template on that account. |
| `SUPABASE_PROJECT_ID`   | variable | Production project ref; the CLI looks up preview branches under it.  |
| `SUPABASE_ACCESS_TOKEN` | secret   | A Supabase personal access token.                                    |

**Domains.** The `sunlo.app` custom domain is set on the `sunlo` Worker's Domains tab in the Cloudflare dashboard, enabled for Production and Preview. Production serves at `https://sunlo.app`. Each preview serves at `https://<preview-name>.sunlo.app`, and each upload also gets its own deployment URL on `sunlo.app`. The `workers.dev` hosts are off, and `wrangler.jsonc` sets `workers_dev` and `preview_urls` to `false` so that a deploy keeps them off. To manage the domain from `wrangler.jsonc` instead, remove it from the dashboard and add `"routes": [{ "pattern": "sunlo.app", "custom_domain": true, "previews_enabled": true }]` ([Custom domains for Previews](https://developers.cloudflare.com/workers/previews/custom-domains/)).

Cloudflare adds `X-Robots-Tag: noindex` to `workers.dev` previews but not to custom-domain previews, so search engines can index a `*.sunlo.app` preview.

**Supabase Auth redirects.** Supabase Auth's redirect allow-list (`additional_redirect_urls` in `supabase/config.toml`) holds `https://*.sunlo.app/**` for the previews. `config.toml` reaches the preview branches only. Previews on production data need the same pattern in the production project's Auth settings (Dashboard › Authentication › URL Configuration), or sign-in links there redirect to the wrong host.
