<!--
The squash commit on `main` takes this title and description, so write both for someone who reads `git log` a year from now.
One pull request is one change (docs/deployment.md, "Pull requests").
Delete each section that does not apply, and delete these comments.
-->

<!-- Start with the problem: what was wrong or missing, and how a learner or a developer met it. Then say what this pull request changes. -->

## Changes

<!--
One bullet per change, ordered for review.
If the commits are worth reading one at a time, rename this section "Commits, in review order" and number them.
If this is a `develop/` branch landing on `main`, say to rebase it or merge it, never squash it.
-->

## Migration

<!-- docs/database.md, "Migrations that deploy safely". Delete this section if nothing under `supabase/` changes. -->

- **Additive:** yes, or no and why it is safe to land.
- **Undo:** how to undo it, or "cannot be undone, because it deletes …".
- **Seeds:**
- **`base.sql` and `src/types/supabase.ts`:** regenerated with the Supabase CLI, or edited by hand and why.

## After the merge

<!-- Steps a person must do by hand: a role password, a backfill script, a dashboard setting. -->

## Checks

<!--
What you ran and what it showed. CI runs the full suite, so list what CI cannot tell a reviewer.
For each new test, say whether it fails without the change. A test that cannot fail checks nothing.
-->

Not verified:

<!-- What a reviewer or CI still needs to confirm: a scene you did not run, a flow you did not click through. -->
