---
name: Sunlo Ship
description: 'Land one Sunlo branch. For a work branch (feature, fix, chore): review the open PR, fix what belongs in it, get CI green, log the rest as a to-do comment, and squash-merge it into its target, main or a collecting branch. For a collecting branch (next-0.37): review it and write its deploy checklist, then stop, because a person lands it. Supports --dry-run. Triggers: ship #878, /sunlo-ship 878, take 878 to done, babysit this PR, merge 878 if it is ready, is next-0.37 ready to land.'
version: 3.0.0
---

# Sunlo Ship

Land one branch: merge it, or stop with a clear question for the maintainer. Invoke as `/sunlo-ship <pr-number> [--dry-run]`.

Merging to `main` deploys (`docs/deployment.md`). `main` has no branch protection, so GitHub merges a red pull request if asked. **This skill is the gate.**

## First, decide what is being shipped

The source branch decides the job, not the target (`docs/deployment.md`, "Branches and merges"):

- **A work branch** (feature, fix, chore): squash-merge it into its target, `main` or a collecting branch. The same steps apply whatever the target is. This skill carries it all the way, unless it finds a blocker.
- **A collecting branch** (`next`, `next-*`, or another branch whose commits are each a squashed pull request, ending in `(#n)`): review it and write its deploy checklist, then stop. A person lands it. See [Collecting branches](#collecting-branches).

If you cannot tell which kind a branch is, ask.

## Work branches

1. **Understand the pull request and its CI.** CI posts its results as `github-actions[bot]` comments ("PR checks" and "Scenetest") and as check runs on the head commit.
2. **Review it** with `/code-review` and `/simplify`.
3. **Fix what belongs in this pull request** on its branch, and get CI green on the result.
4. **Log everything else** as one PR comment with an unchecked to-do list.
5. **Squash-merge it** into its target.
6. **Report** what was done, what is left, and anything the maintainer must decide.

Use your judgment on how to do each step. The rest of this file covers what you cannot work out from the code.

### What to fix, and what to leave

A pull request stays one change. It grows outward only for a reason, with some humility, and with the urgency to ship it and move on.

- **Fix:** a bug the pull request introduces; a broken `CLAUDE.md` rule; a cleanup inside the lines it changes or right next to them; a test it adds that checks nothing worth checking, which you remove.
- **Leave for the to-do list:** pre-existing bugs, wider refactors, tests it could have had.

Before you triage, check the other open pull requests that touch the same files. One of them may already fix what the review finds. Then the finding belongs to that pull request: name it, and do not redo its work.

Fixes follow `CLAUDE.md`: vitest for isolated logic, scenetest for browser flows, oxfmt for formatting.

### Migrations on a work branch

- **Into a collecting branch:** nothing deploys when it merges. Check the migration against `docs/deployment.md`, "Pull requests with a migration", put the findings in the to-do comment, and merge it once CI is green. The person reviews it when the collecting branch lands on `main`.
- **Into `main`:** merging applies it to production. Review it and fix it, but do not merge it. Report what the person must review.

The database tools that get overlooked, so check the pull request used them where it should have:

- `pnpm db-reset && pnpm types && pnpm schema` regenerate `supabase/schemas/base.sql` and `src/types/supabase.ts`. A regeneration can drop the realtime publication list, so read the `base.sql` diff (`src/lib/realtime-publication.test.ts` catches part of it).
- Without Docker, `scripts/db-native.sh` checks that migrations apply and seeds load. Its dump and types are not byte-identical to the Supabase CLI's output.
- New tables and columns need seed rows, with dates relative to `current_date` (`docs/database.md`, "Seed Data Conventions"). `pnpm seeds:data` (`scripts/dump-new-seeds.ts`) turns rows created locally into seed SQL, and `pnpm db-reseed` reloads the seeds.
- A migration that changes phrase, translation or request text may need `scripts/backfill-search-corpus.ts` run against production after the merge. That is a manual step for the description.
- `scripts/recompute-reviews.ts` and `scripts/reclassify-phase1-duplicates.ts` predate the `stage` migration (#724). Do not run them.

## Collecting branches

A collecting branch exists because landing its work one pull request at a time would cause problems for users. Its merge into `main` is a deploy that a person runs at a time they choose. So this skill never lands one. It prepares the merge:

- Review the branch as a whole: CI on its head, and whether it merges cleanly into `main`.
- Review every migration on it against `docs/deployment.md`, "Pull requests with a migration". This is the human review gate for migrations that merged into the branch without one.
- Write the deploy checklist: each migration and anything in it that is not additive, the version skew or downtime to expect, missing seeds, and the steps a person must do by hand after the merge.
- Recommend a merge method: a rebase, or a merge commit when a rebase does not apply cleanly. Never a squash.

If the maintainer is also cutting a release, point them to `sunlo-release-manager`. A release and a collecting branch are separate things.

## Authority

Invoking this skill on a work branch's pull request lets it push fixes to that branch, post one comment on that pull request and merge it. That covers nothing else. Stop and ask instead when:

- the pull request would merge a migration into `main`
- CI is red, and the fix would go beyond this pull request's one change
- a scene fails intermittently: it is a bug to fix in its own pull request, never a check to rerun
- a finding could be a user-visible bug or data loss, and you could not confirm or refute it
- the merge needs a rebase or a force-push
- the pull request is a draft, belongs to someone else, or comes from a fork
- `--dry-run` was passed: change nothing on GitHub, and report what you would have done

## Things that will trip you up

- **`gh pr …` mostly fails** in cloud sessions, because GraphQL is refused. Use `gh api` (REST).
- **Judge CI by check runs only.** The combined commit status reads `pending` forever, because nothing in this repo posts statuses.
- **Merge the tree CI tested.** If the branch is behind its target, bring it up to date and let CI run again. Pass the checked head SHA to the merge call, so a later push makes the merge fail. One exception: if CI is green and you then push a change to docs only, merge without waiting for a new CI run.
- **The squash commit takes the PR's title and description** (`docs/deployment.md`). The repo's default squash message is the branch's commit messages, so set both explicitly.
- **Waiting for CI:** in a cloud session, subscribe to the pull request's activity and end the turn, rather than sleeping.
- **Every GitHub comment ends with the attribution footer** that the session's instructions require.

## Closing

After a merge, "done" means the report. GitHub deletes the branch and closes linked issues by itself.

Close a pull request without merging only when its diff against the target is empty, because the work already shipped another way. For any other reason not to ship it, recommend closing and ask.

## Report

End with a short decision trace the maintainer can check: branch kind, migration or not, the CI verdict on which SHA, freshness, the review findings and where each one went (fixed, to-do, dropped with the reason), and the outcome. If you stopped, name the one thing the maintainer must decide.
