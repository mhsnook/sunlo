<!--
The squash commit on `main` takes this title and description, so write both for someone who reads `git log` a year from now.
Delete each section that does not apply, and delete these comments.
-->

<!-- What was wrong or missing, and what this pull request changes. -->

## Migration

<!-- docs/database.md, "Migrations that deploy safely". -->

- **Undo:** how to undo it, or "cannot be undone, because it deletes …".
- [ ] The migration is additive, or this description says why it is safe to land.
- [ ] Seeds updated, or not needed.
- [ ] `base.sql` and `src/types/supabase.ts` regenerated with the Supabase CLI, or this description says why they were edited by hand.

## After the merge

<!-- One checkbox per step a person must do by hand: a role password, a backfill script, a dashboard setting. -->

## New states

<!--
The states, or kinds of state, that this change adds to the app, and how each one is checked.
A new state brings neighbours with it: its loading state, its error state, how it looks signed out or offline.
Name those too, and say which test covers each. If nothing covers one yet, list it under "Verify by hand" or in a follow-up comment.
-->

## Verify by hand

<!-- One checkbox per check that a reviewer must do, because no test or CI run covers it. -->
