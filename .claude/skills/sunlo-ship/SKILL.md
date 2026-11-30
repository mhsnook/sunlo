---
name: Sunlo Ship
description: 'Take one open Sunlo pull request to done: review it, fix what belongs in it, get CI green, log the rest as a to-do comment, and merge it the way its source branch calls for. A PR with a migration is reviewed but never merged. Supports --dry-run. Triggers: ship #878, /sunlo-ship 878, take 878 to done, babysit this PR, merge 878 if it is ready.'
version: 2.0.0
---

# Sunlo Ship

Take one open pull request to done: merged, or stopped with a clear question for the maintainer. Invoke as `/sunlo-ship <number> [--dry-run]`.

Merging to `main` deploys (`docs/deployment.md`). `main` has no branch protection, so GitHub merges a red pull request if asked. **This skill is the gate.**

## The goal

1. **Understand the pull request and its CI.** CI posts its results as `github-actions[bot]` comments ("PR checks" and "Scenetest") and as check runs on the head commit.
2. **Review it** with `/code-review` and `/simplify`.
3. **Fix what belongs in this pull request** on its branch, and get CI green on the result.
4. **Log everything else** as one PR comment with an unchecked to-do list.
5. **Merge it** with the method its source branch calls for.
6. **Report** what was done, what is left, and anything the maintainer must decide.

Use your judgment on how to do each step. The rest of this file covers what you cannot work out from the code.

## Authority

Invoking this skill on pull request `<n>` lets it push fixes to `<n>`'s branch, post one comment on `<n>` and merge `<n>`. That covers nothing else. Stop and ask instead when:

- the pull request adds or changes a migration (see below)
- CI is red, and the fix would go beyond this pull request's one change
- a scene fails intermittently: it is a bug to fix in its own pull request, never a check to rerun
- a finding could be a user-visible bug or data loss, and you could not confirm or refute it
- the branch kind is unclear, or the merge needs a rebase or a force-push
- the pull request is a draft, belongs to someone else, or comes from a fork
- `--dry-run` was passed: change nothing on GitHub, and report what you would have done

## What to fix, and what to leave

Fix a bug the pull request introduces, a broken `CLAUDE.md` rule, or a cleanup inside the lines it already changes. Leave everything else for the to-do list: pre-existing bugs, wider refactors, tests it could have had. A pull request stays one change.

Before you triage, check the other open pull requests that touch the same files. One of them may already fix what the review finds. Then the finding belongs to that pull request: name it, and do not redo its work.

Fixes follow `CLAUDE.md`: vitest for isolated logic, scenetest for browser flows, oxfmt for formatting.

## Things that will trip you up

- **`gh pr …` mostly fails** in cloud sessions, because GraphQL is refused. Use `gh api` (REST).
- **Judge CI by check runs only.** The combined commit status reads `pending` forever, because nothing in this repo posts statuses.
- **Merge the tree CI tested.** If the branch is behind its base, bring it up to date and let CI run again. Pass the checked head SHA to the merge call, so a later push makes the merge fail.
- **The squash commit takes the PR's title and description** (`docs/deployment.md`). The repo's default squash message is the branch's commit messages, so set both explicitly.
- **Branch kind decides the merge method.** `develop`, `next` and `next-*` are collecting branches: rebase-merge them, and never squash one unless the maintainer says to fold it. Every other branch is a work branch: squash it. If a branch with another name has `(#n)` on every commit, ask.
- **Waiting for CI:** in a cloud session, subscribe to the pull request's activity and end the turn, rather than sleeping.
- **Every GitHub comment ends with the attribution footer** that the session's instructions require.

## Migration pull requests

If the pull request touches `supabase/migrations/`, review and fix it, but never merge it. A person reviews it on the pull request. Check it against `docs/deployment.md`, "Pull requests with a migration", and report what that person must look at: each migration file, anything that is not additive, the `Supabase Preview` result, whether `base.sql` and the generated types were regenerated, and whether the description says how to undo it.

## Closing

After a merge, "done" means the report. GitHub deletes the branch and closes linked issues by itself. A release pull request (a version bump) also needs a tag: remind the maintainer.

Close a pull request without merging only when its diff against the base is empty, because the work already shipped another way. For any other reason not to ship it, recommend closing and ask.

## Report

End with a short decision trace the maintainer can check: migration or not, the CI verdict on which SHA, branch kind and merge method, freshness, the review findings and where each one went (fixed, to-do, dropped with the reason), and the outcome. If you stopped, name the one thing the maintainer must decide.

## Relation to the release skill

`sunlo-release-manager` writes a release pull request; this skill gates and merges any pull request, a release pull request included. They stay separate because one writes content and the other ships it.
