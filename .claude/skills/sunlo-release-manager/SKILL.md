---
name: Sunlo Release Manager
description: 'Cut a Sunlo release from main: check the schema artifacts, run the gates, bump the version, write the CHANGELOG entry for every PR since the last release tag, and open the release PR. Carries the changelog voice rules. Triggers: cut 0.37, prep the release, prepare a new release, write the changelog.'
version: 2.0.0
---

# Sunlo Release Manager

Cut a release from `main`: check the schema artifacts, run the gates, bump the version, write the changelog entry, and open the release pull request.

Invoke when the developer says _"cut 0.37,"_ _"prep the release"_ or similar.

**This skill never merges and never tags.** The developer squash-merges the release pull request and tags the merge commit `v<version>`. Say so when you hand off.

A release is a version number on `main`'s history, not a branch. Every pull request is already in production when it merges, so the release only names what shipped. `docs/deployment.md` has the rest.

## What the history looks like

Every piece of work lands on `main` as one commit: a work branch is squash-merged, and a collecting branch such as `next-0.37` is rebase-merged so each of its commits stays. The release covers every commit since the last release tag:

```bash
git log --oneline <last-tag>..origin/main
```

## 1. Read the state

```bash
git fetch origin main --tags
git describe --tags --abbrev=0 origin/main        # the last release tag
git log --oneline "$(git describe --tags --abbrev=0 origin/main)"..origin/main
```

Also check for open pull requests that are about to merge. If one is close, say so and let the developer decide whether to wait for it.

## 2. Check the schema artifacts

Only when a pull request since the last tag added a migration. Each migration pull request should have regenerated them; this catches one that did not.

```bash
pnpm db-reset && pnpm types && pnpm schema
```

**Review the `base.sql` diff closely.** A regeneration can silently drop the `supabase_realtime` publication list — `docs/database.md` warns about this and `src/lib/realtime-publication.test.ts` only catches part of it.

Without Docker (a Claude Code web session), `scripts/db-native.sh` validates that migrations apply and seeds load, but its `dump` and `types` go through `pg_dump` and a standalone `postgres-meta`, so the output is **not** byte-identical. Hand-edit `base.sql` and `src/types/supabase.ts` to match, and tell the developer they want a real regeneration locally before merging.

## 3. Run the gates

```bash
pnpm format          # oxfmt for TS/JS/CSS/MD/JSON, prettier for SQL
pnpm check           # tsrs -b
pnpm lint            # oxlint then eslint
pnpm test:unit       # vitest
pnpm scene           # needs supabase running + a dev server
```

Report the lint warning count against the previous release's count rather than calling a standing warning a failure.

Then the build, which has a footgun (`docs/deployment.md`, "Build Environment Footgun"):

```bash
cp .env.example .env        # its local-default VITE_SUPABASE_* values are enough
pnpm build
grep -l GoTrueClient dist/client/assets/*.js    # must match, or the SDK got tree-shaken out
```

Do not proceed on a failing gate. A skipped gate goes in the hand-off, named.

## 4. Bump the version

Bump the minor version (`0.36.0` → `0.37.0`) unless the developer names a version. Use the version they name when they do, such as a patch release (`0.36.1`).

Edit `package.json` only. `pnpm-lock.yaml` does not record the root version, so `pnpm install` changes nothing — do not stage it.

## 5. Write the changelog entry

The entry covers every pull request since the last release tag (step 1).

Add the entry above the previous version heading in `CHANGELOG.md`:

```markdown
## v0.37 - <Theme naming the two or three things that actually landed>

_3 September, 2026_

### Refactors
### Improvements
### Fixes
### Testing
### Tooling
### Migrations
```

Use only the sections that have content, in that order. Tooling is for changes to how we build, run and develop the app (the package manager, CI, local scripts), not to the app itself.

### Keep it short

**One or two sentences per bullet.** A third is a smell; reach for it only on exceedingly gnarly work. The PR is one click away — do not reconstruct its reasoning, its mechanism, or its call-site counts.

The best bullet is three words and a PR number:

✅ Realtime threads #790
✅ Finish soft deletes #787
✅ #794 keeps archived phrases and translations off the reading surfaces.

❌ Any of those plus the RLS-frame mechanics, the table names, the trigger names, the view names, and how many read sites changed.

### Name the subject in every clause

Write "`phrasesFull` drops archived rows and `phrasesComposed` keeps them" — never "the pair", "one of them", "both halves", "that one". A reader should not have to work out which thing a clause is about.

### Migrations: describe the change, not the schema

The filename carries the technical detail and a reader can open the file.

✅ `20260831120000_enable_realtime_for_thread_tables.sql` — enables realtime for thread-related tables: comments, phrase links (from playlists or comments), phrase tags

❌ `20260831120000_enable_realtime_for_thread_tables.sql` — adds `request_comment`, `comment_phrase_link`, `playlist_phrase_link` and `phrase_tag` to the `supabase_realtime` publication, and re-opens the three link tables' SELECT policies to `using (true)`

### A "Testing" section is for changes to how we test

Every important change should have tests, so tests alone are not news. Include the section only when the way we test changed — a scenetest upgrade that changes how assertions work — or when the range of coverage moved notably. One new unit test is one line, or nothing.

✅ Added a new unit test to fail when a published table violates our soft-delete policy.

## 6. Commit and open the pull request

```bash
git checkout -b release-v<version> origin/main
git add package.json CHANGELOG.md
git commit -m "Bump to v<version> and write its changelog entry"
git push -u origin release-v<version>
```

Open the pull request into `main`. If a pull request merges to `main` while it is open, rebase onto `origin/main`, re-run `pnpm check` and `pnpm test:unit`, and add a changelog bullet for the new pull request.

## 7. Hand off

Report, briefly:

- the version prepared, and the one-line-per-PR list going into it
- every gate that ran, with its result — and every gate that did not run, with why
- anything deferred, and whether you opened a follow-up issue for it

Then remind the developer that squash-merging the release pull request and `git tag v<version>` on its merge commit are theirs to do.

Offer a follow-up issue for anything the release leaves undone. Title it for the work, not the release — "Misc cleanups from release" tells a triager nothing.
