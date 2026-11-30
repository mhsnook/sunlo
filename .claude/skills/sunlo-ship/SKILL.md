---
name: Sunlo Ship
description: 'Take one open Sunlo pull request to done: read it and its CI, run /code-review and /simplify, fix what is worth fixing on its branch, wait for green CI, log the rest as a to-do comment, and merge it with the method its source branch calls for (squash a work branch, rebase a collecting branch). A PR with a migration is reviewed and fixed but never merged. Supports --dry-run. Triggers: ship #878, /sunlo-ship 878, take 878 to done, babysit this PR, merge 878 if it is ready.'
version: 1.0.0
---

# Sunlo Ship

Take one open pull request to done. Invoke as `/sunlo-ship <number> [--dry-run] [review level]`, or as _"ship #878,"_ _"take 878 to done"_ and similar.

Merging to `main` deploys (`docs/deployment.md`), and `main` has no branch protection: GitHub merges a pull request with red CI if asked to. **This skill is the gate.** Every merge goes through the checks below, with no shortcut.

## Authority

The maintainer invoking this skill on pull request `<n>` gives it authority to do these things to `<n>`, and only to `<n>`:

- push fixes to its head branch
- post one to-do comment on it
- merge it, if every condition in [Merge](#7-merge) holds
- close it, only in the one case in [Close](#close-a-pull-request-without-merging)

It stops and asks before anything else, and in each of these cases:

| Situation                                                                                     | Do                                                                  |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| The PR adds or changes a file under `supabase/migrations/`                                    | Review and fix, never merge ([Migrations](#migration-pull-requests)) |
| CI is red, and the fix is outside this PR's change                                            | Report the failure and stop                                         |
| A scene fails, and the failure looks intermittent                                             | Stop; never rerun ([Red CI](#red-ci))                               |
| A finding could be a user-visible bug or data loss, and you could not confirm or refute it   | Ask before merging                                                  |
| The branch kind is unclear ([Branch kind](#3-decide-the-branch-kind))                         | Ask which merge method                                              |
| The PR is a draft                                                                             | Ask: a draft says its author thinks it is not ready                 |
| The PR's author is not the maintainer, or its head is on a fork                               | Push nothing; report findings and ask                               |
| Its base is neither `main` nor a collecting branch                                            | Ask                                                                 |
| The branch needs a rebase or a force-push                                                     | Ask                                                                 |
| `--dry-run`                                                                                   | Push nothing, post nothing, merge nothing; report the trace         |

Authority does not carry over: a merge approved for one pull request is not approval for the next.

## 1. Read the pull request

```bash
N=<number>; R=repos/mhsnook/sunlo
gh api $R/pulls/$N --jq '{title,state,draft,user:.user.login,base:.base.ref,head:.head.ref,head_repo:.head.repo.full_name,sha:.head.sha,mergeable,mergeable_state}'
gh api "$R/pulls/$N/files?per_page=100" --jq '.[] | "\(.status) \(.filename) +\(.additions) -\(.deletions)"'
gh api "$R/pulls/$N/commits?per_page=100" --jq '.[] | "\(.sha[0:7]) \(.commit.message|split("\n")[0])"'
gh api $R/compare/<base>...<head-ref> --jq '{ahead_by,behind_by}'
```

Most `gh pr …` commands fail in Claude Code cloud sessions, because those sessions refuse GraphQL (`gh pr diff` works). Use `gh api` (REST) for everything else. `mergeable` can read `null` on the first call while GitHub computes it; read it again.

Record these for the decision trace: the head SHA, the base, whether a file under `supabase/migrations/` changed, whether the head is behind its base, and whether the PR changes `package.json`'s `version` (a release PR, see step 8).

**Find open pull requests that touch the same files.** Another open pull request may already fix what the review is about to find:

```bash
gh api "$R/pulls?state=open&per_page=100" --jq '.[].number' | while read -r M; do
  [ "$M" = "$N" ] && continue
  gh api "$R/pulls/$M/files?per_page=100" --jq ".[].filename | \"#$M \(.)\""
done | grep -Ff <(gh api "$R/pulls/$N/files?per_page=100" --jq '.[].filename')
```

Read the overlapping pull request's change to those files before step 4. The PR's own description often names it.

## 2. Read CI

Judge CI by the **check runs on the head SHA** and nothing else. The combined status endpoint (`commits/<sha>/status`) reads `pending` when the repo has no commit statuses at all, so it never turns green.

```bash
gh api "$R/commits/<sha>/check-runs?per_page=100" --jq '.check_runs[] | "\(.name) | \(.status) | \(.conclusion)"'
```

CI is green when every check run is `completed` with `success`, `skipped` or `neutral`, and these runs are present:

- `report`, the PR checks gate (type errors, lint delta, formatter, build, unit tests)
- `scenetest` (`skipped` is fine when the PR touches only `apps/admin/`)
- `Supabase Preview`, which must be `success`, not `skipped`, when the PR has a migration

The bot comments give the detail. Read them for the to-do list, not for the verdict:

```bash
gh api "$R/issues/$N/comments?per_page=100" --jq '.[] | select(.user.login=="github-actions[bot]") | "--- \(.updated_at)\n\(.body)"'
```

- `<!-- ci-delta:pr-checks -->` / `### PR checks`: the type-error and lint deltas, formatter drift, bundle size, unit tests, the build content scan.
- `### Scenetest`: scenes completed, assertions passed, console errors, and the failing scenes.
- `### Cloudflare preview`: the preview URL, for the hand-off.

A comment older than the head commit describes an earlier push. Wait for the new one.

### Red CI

Read the failing job's log (`gh api $R/actions/jobs/<job_id>/logs`, the job id is in the check run's `details_url`). Then decide:

- **The PR caused it** (a type error, a lint regression, a unit test, a scene that covers the changed code): fix it on the branch in step 5. A fix found in review belongs in the same pull request.
- **A scene failed that this PR's change cannot reach, or a scene that passed on an earlier run of the same code:** treat it as intermittent. An intermittent scene is a bug to fix, not a check to rerun (`docs/deployment.md`). Never rerun the job to get green. Stop, name the scene and its failing assertion, and offer to fix it in its own pull request. Ordering bugs in synced rows were the cause last time: `learner adds a freshly-created phrase from the feed and cycles its card status` failed intermittently until #894.
- **Anything else:** report it and stop.

## 3. Decide the branch kind

The source branch decides the merge method (`docs/deployment.md`, "One piece of work, one commit"):

1. **The head ref is `develop`, `next` or `next-*`:** a collecting branch. Rebase-merge it.
2. **Otherwise, if it has two or more commits and every commit subject ends in `(#<n>)`:** it looks like a collecting branch under another name. Ask.
3. **Otherwise:** a work branch. Squash-merge it.

Rule 1 goes by name on purpose. A collecting branch can hold commits that were never pull requests of their own (`next-0.37` holds two plain commits), so the `(#n)` suffix only backs up the name. Never squash a collecting branch unless the maintainer says to fold it.

## 4. Review

Check out the head branch, so the review skills see the diff and the fixes land on it:

```bash
git fetch origin <head-ref>
git checkout -B <head-ref> FETCH_HEAD
```

Then run, in this order:

1. **`/code-review <level> <n>`**: pass the review level the maintainer gave, or leave it out. Never pass `max` unless the maintainer asks for it. Do not pass `--fix` or `--comment`: this skill decides what to fix and posts one comment of its own.
2. **`/simplify`** on the checked-out branch. It edits the working tree directly. Read its diff with `git diff` before you keep any of it.

Sort every finding into one of three piles:

- **Fix now:** a correctness bug this PR introduces; a broken `CLAUDE.md` hard rule; a cleanup inside lines this PR already changes. Keep each fix small.
- **To-do:** a pre-existing bug, a refactor beyond the diff, a test the PR could have had but does not need to merge, a bundle increase the PR does not explain. Anything that would widen the PR past one change goes here.
- **Drop:** a finding you checked and found wrong, or one that an overlapping open pull request already handles (step 1). Name it in the trace with the reason or the pull request, so a reader sees it was considered.

A finding you cannot confirm or refute goes into **To-do** if it is low-stakes, and to the maintainer as a question before the merge if it could be a user-visible bug or data loss.

Revert any `/simplify` edit that is not in the **Fix now** pile: `git checkout -- <file>` or `git restore -p`.

## 5. Fix and push

Follow `CLAUDE.md` for every fix:

- A fix to isolated logic gets a vitest test beside the code. A fix to a browser flow gets a scenetest scene, markdown by default.
- Format with oxfmt (the pre-commit hook does it for staged files), never prettier, except for SQL.
- Run the gates that the fix touches before you push: `pnpm check`, `pnpm lint`, `pnpm test:unit`.

Commit each fix with a message that says what it fixes and why, then push to the PR's head branch:

```bash
git push origin <head-ref>
```

Never push to `main`, and never force-push a branch you did not create in this session.

**If the head is behind its base**, bring it up to date before the merge, so the merge lands a tree CI has tested:

- A work branch: `git merge --no-edit origin/<base>` on the head branch, then push. The squash removes the merge commit.
- A collecting branch: ask. It needs a rebase and a force-push, and other branches may be cut from it.

If there were no fixes and the head is current, skip this step.

## 6. Wait for green

After a push, CI runs again on the new head SHA. Wait without a foreground `sleep`:

- **In a Claude Code cloud session:** call `subscribe_pr_activity` for the PR and end the turn. The CI results arrive as events.
- **Elsewhere:** run a poll in the background (a scenetest run takes ≈8 minutes):

  ```bash
  until gh api "$R/commits/<sha>/check-runs?per_page=100" \
    --jq '(any(.check_runs[]; .name == "report")) and (all(.check_runs[]; .status == "completed"))' \
    | grep -qx true; do sleep 60; done
  ```

  The loop waits for `report` to exist, because GitHub creates the check runs a little after the push and an empty list counts as all completed.

Then repeat step 2 on the new SHA. If CI is red again, go back to [Red CI](#red-ci). Stop after two fix rounds and report: a third round means the review missed something a person should look at.

## 7. Merge

Merge only when every one of these holds. If one fails, stop and report which:

- [ ] Not `--dry-run`.
- [ ] No file under `supabase/migrations/` changed.
- [ ] The PR is open, not a draft, and its base is `main` or a collecting branch.
- [ ] CI is green on the current head SHA (step 2).
- [ ] The head is not behind its base, and `mergeable_state` is `clean`.
- [ ] The branch kind is decided (step 3).
- [ ] No question for the maintainer is open.

### Post the to-do comment first

If the To-do pile has items, or you pushed fixes, post one comment before the merge, so it sits on the pull request's record above the merge:

```markdown
### Left for later

The review before merge found these. None of them blocks the merge.

- [ ] `<path>:<line>`: <what is wrong, and why it can wait>.
- [ ] <a missing test or a follow-up change, named so someone can pick it up cold>.

Fixed in this pull request before merge: `<sha>` <one line each>.

---
_Generated by [Claude Code](https://claude.ai/code)_
```

Every comment this skill writes ends with that footer. If neither pile has anything, post no comment.

```bash
gh api -X POST $R/issues/$N/comments -F body=@todo.md
```

### Merge with the source branch's method

Pass `sha`, so GitHub refuses the merge (HTTP 409) if someone pushed after your last CI check.

A work branch, squashed. Pass the title and description explicitly: the repo's default squash message is the branch's commit messages, not the pull request's description.

```bash
gh api "$R/pulls/$N" --jq .body > body.md
gh api -X PUT $R/pulls/$N/merge -f merge_method=squash -f sha=<sha> \
  -f commit_title="<PR title> (#$N)" -F commit_message=@body.md
```

A collecting branch, rebased:

```bash
gh api -X PUT $R/pulls/$N/merge -f merge_method=rebase -f sha=<sha>
```

Confirm the result reads `"merged": true`. GitHub deletes the head branch on merge (the repo's `delete_branch_on_merge` setting). Any later work on it goes on a new branch name (`CLAUDE.md`).

## 8. After the merge

- **The deploy.** A merge to `main` starts Workers Builds. Read the merge commit's check runs once (`Workers Builds: sunlo`) and report what they say at that moment. Do not wait for the build to finish.
- **A release PR** (it bumps `package.json`'s `version`): remind the maintainer to tag the merge commit, `git tag v<version> <merge-sha> && git push origin v<version>`. Tag it yourself only if they ask.
- **Issues.** A `Fixes #<n>` line in the description closes that issue when the PR merges to `main`. Mention which issues closed.

## Migration pull requests

A PR that changes `supabase/migrations/` gets steps 1–6, but never step 7. Merging it applies the migration to production, so a person reviews it on the pull request. Check each rule from `docs/deployment.md`, "Pull requests with a migration", and report what you found:

1. **Additive.** Read every migration file. Flag each statement that needs two pull requests: `drop` of a column, table or function; a `rename`; `alter column … type`; `set not null` or a tighter `check` on a column the app writes; a narrower RLS policy (`drop policy`, `alter policy`, a `create policy` that replaces a wider one). Each flag names the file and line.
2. **Preview database.** The `Supabase Preview` check run is `success`. The `scenetest` run also replays every migration on a local Supabase.
3. **Regenerated artifacts.** `supabase/schemas/base.sql` and `src/types/supabase.ts` changed in the same pull request. If they did not, say so.
4. **Undo.** The description says how to undo the migration, or says that it deletes data and cannot be undone, and lists any step a person must do by hand after the merge.

The report ends with the list a person must review: each migration file, each flag from rule 1, and any rule that failed. Then say plainly that the merge is theirs.

## Close a pull request without merging

The skill closes a pull request on its own in one case only: its diff against the current base is empty, because the work already shipped by another route.

```bash
gh api $R/compare/<base>...<head-ref> --jq '.files | length'   # 0 = nothing left to ship
```

Before closing, post a comment that names the commit on the base that carries the change, then:

```bash
gh api -X PATCH $R/pulls/$N -f state=closed
```

For every other reason a pull request should not ship (another open pull request supersedes it, the approach is wrong, the work is abandoned), recommend closing with the reason, and ask.

After a merge, "done" means the report below. Nothing else needs closing: GitHub deletes the branch and closes linked issues.

## Report

End with a decision trace the maintainer can check line by line, then the outcome:

```markdown
**#<n> <title>**: merged as `<merge-sha>` (squash) | stopped: <reason>

| Step      | Finding                                                   | Decision                     |
| --------- | --------------------------------------------------------- | ---------------------------- |
| Migration | <none, or the files>                                      | merge path / review only     |
| CI        | <count> check runs on `<sha>`: <conclusions>; scenes x/y  | green / red: <run>           |
| Branch    | `<head-ref>` → `<base>`, <work / collecting> branch       | squash / rebase / ask        |
| Freshness | <n> commits behind `<base>`                               | current / merged base in     |
| Review    | <n> findings: <fixed>, <to-do>, <dropped, with reasons>   | <commits pushed>             |
| Merge     | <each condition, or the one that failed>                  | merged / stopped             |

Left for later: <the to-do comment's link, or "nothing">.
Deploy: <`Workers Builds: sunlo` status at merge time>.
```

For a stop, the outcome line says why it stopped and the one thing the maintainer must decide.

## Relation to the release skill

`sunlo-release-manager` writes a release pull request: it picks the version, runs the gates and writes the changelog in its voice. This skill takes any open pull request to merge, a release pull request included. They stay separate because one writes content and the other gates and merges it: the release skill still never merges, and this skill writes no changelog. To cut and ship a release, run the release skill, then `/sunlo-ship` on the pull request it opens.
