---
name: Sunlo Release Manager
description: 'Cut a Sunlo release: list what shipped since the last tag, look for missing tests (or over-testing) and seeds across it, write the CHANGELOG entry in its voice, bump the version, and tag. Separate from landing features or collecting branches, which sunlo-ship prepares. Triggers: cut 0.37, cut a new release, prep the release, prepare a new release, write the changelog.'
version: 3.0.0
---

# Sunlo Release Manager

A release names what already shipped. Every pull request is in production when it merges to `main`, so a release gates nothing: it is a version number, a changelog entry and a tag. Cut one whenever enough has shipped to name.

A release is separate from a collecting branch (`develop/0.38`, `develop/some-bigger-feature`). Landing a collecting branch is a deploy, and `sunlo-ship` prepares it. Cut a release before or after that, or with no collecting branch at all. On a collecting branch, the release commit can be one un-squashed commit so it lands on main as one commit.

## 1. List what shipped

Everything since the last release tag:

```bash
git fetch origin main --tags
git log --oneline "$(git describe --tags --abbrev=0 origin/main)"..origin/main
```

If a collecting branch is about to land, its commits belong in this release too: `git log --oneline origin/main..origin/develop/<name>`.

## 2. Look for gaps

Each pull request was reviewed on its own. Look across the whole range for what slipped between them, and report it rather than fixing it here:

- behavior that shipped without a test (`CLAUDE.md`: vitest for isolated logic, scenetest for browser flows)
- new tables or columns without seed rows (`docs/database.md`, "Seed Data Conventions")
- a manual step after a migration that nobody has done yet, such as a role password or a backfill
- over-testing where we may have written more expensive tests in feature development than are needed to prevent regressions
- un-documented state machines (see `docs/state-machines.md`)
- cross-module architectural concerns not documented in `docs/architecture.md`
- single-module implementation concerns inappropriately documented in `docs/architecture.md` -- keep that file high-level, propose other docs like `src/<feature-folder>/readme.md` or `docs/<concern>.md`

## 3. Write the changelog entry

The entry covers every commit from step 1. Add the entry above the previous version heading in `CHANGELOG.md`:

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

If you like, it's fine to use different headings, e.g. in a release where the vast majority of the work concerns a single feature area or milestone or epic, you might instead do this:

```markdown
_3 September, 2026_

### New User Journey Management System

- brief explanation (#234, #235, #236)
- general outline (#237, #238, #239)

### Refactors
### Fixes
### Migrations
```

Use only the sections that have content, and feel free to adapt the categories as you deem fit; take guidance more from previous releases, so our style evolves with the content. Tooling is for changes to how we build, run and develop the app (the package manager, CI, local scripts), not to the app itself.

### Keep it short

**Use imperative commit-subject style for each bullet.** The PR is one click away — do not reconstruct its reasoning, its mechanism, or its call-site counts. The best bullet is "verb object location" with about 2 words for each part, and a PR number:

✅ Add realtime threads to DMs #790
✅ Finish soft deletes for public content #787
✅ Exclude archived content from reading surfaces #794

**Name the subject in every clause.** Write "Drop archived rows from `phrasesFull` but not `phrasesComposed`" — not "the pair", "one of them", "both halves", "that one". A reader should not have to work out which thing a clause is about.

### Migrations: describe the change, not the schema

The filename carries the technical detail and a reader can open the file.

✅ `20260831120000_enable_realtime_for_thread_tables.sql` — enables realtime for thread-related tables: comments, phrase links (from playlists or comments), phrase tags

❌ `20260831120000_enable_realtime_for_thread_tables.sql` — adds `request_comment`, `comment_phrase_link`, `playlist_phrase_link` and `phrase_tag` to the `supabase_realtime` publication, and re-opens the three link tables' SELECT policies to `using (true)`

### A "Testing" section is for changes to how we test

Every important change should have tests, so tests alone are not news. Include the section only when the way we test changed — a scenetest upgrade that changes how assertions work — or when the range of coverage moved notably. One new unit test is one line, or nothing.

✅ Added unit tests to fail when violating our soft-delete policy #621

## 4. Bump the version and tag

Bump the minor version in `package.json` (`0.36.0` → `0.37.0`) unless the maintainer names a different type of version change. Edit `package.json` only; `pnpm-lock.yaml` does not record the root version.

The bump and the changelog entry land like any other change: as a feature branch into `main`, through `sunlo-ship`. If a collecting branch is about to land, they can go on that branch instead.

Then tag the commit that carries the bump, and push the tag:

```bash
git tag v<version> <commit> && git push origin v<version>
```

In Sunlo a tag has no side effects: nothing builds or deploys from one. So tag it yourself once the bump is on `main`. In a repo where a tag triggers a build or a publish, ask first.

## 5. Hand off

Report briefly: the version, the one-line-per-PR list in it, the gaps from step 2, and whether the tag is pushed. Offer a follow-up issue for each gap, titled for the work, not the release: "Misc cleanups from release" tells a triager nothing.
