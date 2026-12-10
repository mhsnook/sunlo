# Database Workflow & Conventions

## Commands

```bash
pnpm migrate       # write a migration from local schema changes
pnpm types         # regenerate src/types/supabase.ts
pnpm schema        # regenerate supabase/schemas/base.sql
pnpm seeds:data    # dump current seed data
pnpm seeds:corpus  # dump the search corpus only
pnpm db-reseed     # reseed the local database
pnpm db-reset      # supabase db reset
```

**Important**: review the `base.sql` and seed diffs before committing — a regeneration can silently drop things like the realtime publication list.

## Workflow

1. Use Supabase Studio (http://localhost:54323) to modify schema/data
2. When the feature works, run `pnpm migrate` to create the migration
3. Run `pnpm types && pnpm schema` to regenerate the types and `base.sql`

The whole schema is one file, `supabase/schemas/base.sql`. Migrations live in `supabase/migrations/`, and seed files (`supabase/seeds/seed-*.sql`) load in alphabetical order.

## Migrations that deploy safely

A merge to `main` applies new migrations to production a few seconds before or after the new app goes live (`docs/deployment.md`). Some migrations are harmless. Others can lose data, cause downtime, or be impossible to undo, such as one that folds two tables' data together.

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

   If the change cannot be additive and the skew would hurt users, land it through a collecting branch (`docs/deployment.md`, "Branches").

2. **The migration has a green preview database.** The `Supabase Preview` check applies the migration to the pull request's preview branch. The scenetest suite in CI replays every migration on a local Supabase.
3. **A person reviews the migration file**, and the regenerated `base.sql` and `src/types/supabase.ts`, before it reaches `main`.
4. **New tables and columns have seed rows** ([Seed Data Conventions](#seed-data-conventions)).
5. **The pull request description says how to undo the migration**, or says that it cannot be undone because it deletes data. It also lists any step a person must do by hand after the merge, such as setting a role's password or running a backfill script.

## Web sessions / no Docker: validating migrations natively

The workflow above needs `supabase start`, which runs the stack as Docker
containers. Claude Code web sessions have no Docker, so use
`scripts/db-native.sh` — it stands up a plain Postgres 16 and reproduces the
minimal Supabase baseline (see `supabase/dev-native/`) so you can exercise a
migration without pulling to a local machine:

```bash
scripts/db-native.sh reset                              # bootstrap + base.sql + all seeds
scripts/db-native.sh apply supabase/migrations/<new>.sql  # does the new migration apply?
scripts/db-native.sh psql -c '\d some_table'            # poke around
```

It confirms that migrations apply and seeds load. Known limits:

- It connects as `postgres`, a superuser, so RLS does not apply to its own
  queries. To test a policy, set the JWT claims and switch to the
  `authenticated` role, as `atlas/README.md` shows in "Reproducing a finding by
  hand". `auth.uid()` then reads the claim, as it does on Supabase.
- `reset` builds from `base.sql` and applies new migrations on top, rather
  than replaying the full history (the plv8 migrations can't run natively; CI
  still replays everything via Docker).

Full detail lives in the header of `scripts/db-native.sh`.

The `State atlas hammer` CI job also builds its database from `base.sql`. It
tests a migration's policies only once `base.sql` holds the migration, so a
pull request that adds a migration without updating `base.sql` passes the
hammer untested.

### Updating `base.sql` without Docker

`pnpm run schema` needs Docker, so a session without it must still update
`base.sql` for every object a migration changes. Never write that SQL by hand:
a hand-written object reads differently from a dump, and the next
`pnpm run schema` rewrites it, which leaves a confusing diff for whoever runs
it. Copy each changed object from a native dump instead:

1. `scripts/db-native.sh reset`, then `scripts/db-native.sh apply` your
   migration.
2. `scripts/db-native.sh dump /path/to/scratch.sql` (not the default path: the
   whole dump does not replace `base.sql`).
3. Delete the `\restrict` and `\unrestrict` lines, which prettier cannot
   parse. Then format a copy placed under `supabase/` with
   `npx prettier --write`, so it picks up the repo's SQL settings, and delete
   the copy afterwards.
4. Copy only the objects your migration changes into `base.sql`, in place of
   their old text. Where pg_dump writes `create`, `base.sql` writes
   `create or replace` or `create table if not exists`.
5. Keep the table-qualified column names. The Supabase CLI's Postgres writes
   `"a"."uid"` where the native Postgres 16 writes `"uid"`; compare a view
   such as `public_profile` in `base.sql` with the dump to see it.
6. Check that Postgres reads the result the same way: compare
   `pg_get_viewdef` (or `\d`) for each object after step 1 with the same
   output after a `reset` from the new `base.sql`.

`scripts/db-native.sh types` has the same limit for `src/types/supabase.ts`:
its output is not byte-identical to `supabase gen types`, so edit the types by
hand only for the columns that changed, and say so in the pull request.

## Schema Patterns

- **Primary keys**: Always UUID with `id uuid default gen_random_uuid() not null`
- **Table names**: Singular (e.g., `phrase` not `phrases`)
- **Timestamps**: Use `created_at timestamp with time zone default now() not null`
- **`updated_at` on published tables**: a table in `supabase_realtime` that takes updates has `updated_at timestamp with time zone default now() not null` and the `set_updated_at` trigger (`before insert or update ... for each row`). The client orders the rows it receives by `updated_at` (see `docs/mutations.md`), so the column has to change on every write. The trigger stamps `clock_timestamp()` on update and caps an insert's value at the server clock. A trigger that checks which columns changed, like `guard_soft_delete_only`, must ignore `updated_at`. Append-only published tables (`friend_request_action`, `user_review_session`, `user_review_milestone`) need neither.
- **User data**: Private tables use `uid` field with Row Level Security (RLS)
- **Soft delete**: users mark rows `deleted` or `archived`, never hard delete (it messes with realtime — see Gotchas). The new state models plan one exception: a row that carries nothing worth keeping is deleted when removed. That covers upvotes, phrase tags, message-tag links, and comment and playlist phrase links (`docs/state-machines.md`, §9), and an un-hearted card with no reviews (§4).
- **Every row gets an `id`**, join tables included, so client collection keys are uniform. Where a pair must be unique, say so with a partial unique index over the live rows: `unique (a_id, b_id) where deleted = false`.
- **Tombstones**: if a removed row still holds active comments, blank its text and leave the row in place, public, so the replies keep a parent. `request_comment` is the only one today: `blank_removed_comment` clears `content`, and the UI hides the author. The `uid` column stays, because the UPDATE policy and the upvote joins key on it.

- **Drafts**: `phrase.draft` marks content a machine wrote that no person has confirmed. The client sets it on insert. Only the `confirm_draft_phrase` RPC clears it, for admins and for users with the phrase's language at `fluent` in `languages_known`. The phrase UPDATE policy stays admin-only.

### The three soft-delete shapes in use

| Shape                                                                    | Example                                          | Where                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------ | ----------------------------------------------------- |
| Public, archived, still visible to its owner and admins                  | `phrase.archived`, `phrase_translation.archived` | `src/components/cards/admin-archive-phrase.tsx:8`     |
| Private, archived, only ever visible to its owner                        | `user_deck.archived`                             | `src/routes/_user/learn/-archive-deck-button.tsx:32`  |
| Public, not recoverable, keeps its replies and shows a "removed" message | `request_comment.deleted`                        | `src/components/comments/comment-with-replies.tsx:85` |

Join and upvote tables all use the first shape with `deleted` rather than `archived`.

## Row Level Security (RLS)

- Never expose tables with `uid` field without RLS
- RLS filters data automatically - can load whole tables for user collections
- Create public views for shared data, carefully vet what's exposed
- **Anonymous users** (Supabase anonymous sign-in, for the coach) have the `authenticated` role and the `is_anonymous` JWT claim. They may write their own `user_` tables and nothing else. A new table that people insert public content into needs the restrictive policy from `20261125120000_anonymous_visitors.sql`, or anonymous users can write to it. A new `security definer` function that writes public content needs an `if public.is_anonymous()` check, because RLS does not reach it. A new column that shows on `public_profile` belongs in the `guard_anonymous_profile` trigger:
  ```sql
  create policy "Anonymous users cannot add public content" on public.new_table
  as restrictive for insert to authenticated
  with check (not (select public.is_anonymous()));
  ```
- Use explicit `uid` checks in queries for faster query planning:
  ```typescript
  .eq('uid', userId!)
  ```

## Admin reads (`admin_reader`)

`admin_reader` makes usage data available to a first-party analytics app, which lives in its own repository and queries this database directly. The role is read-only and carries `bypassrls`, so it can count across every user's rows. This repository owns it, because the role is schema.

A new table in `public` inherits `select` automatically, through `alter default privileges`. If the table holds text that people wrote to each other, revoke `select` on the table and grant only the columns that counting needs, as `chat_message` and `feedback` do.

## User Data Management

- **Profile data**: Attach to Profile table (username, avatar, preferred languages)
- **User metadata**: Only use `user.user_metadata` for UI-critical fields (currently just `user_role`)
- Always validate user owns data before mutations

## Seed Data Conventions

All seed data uses relative date calculations from `current_date`:

```sql
created_at = current_date - 4 + interval '2 minute' day_session = (current_date - 4 + interval '2 minute' - interval '4 hour')::date
```

This ensures seed data remains relevant (cards "created 4 days ago" are always 4 days old). When modifying seeds, maintain this pattern for dates.

## Gotchas

**A realtime-published table must not narrow its SELECT policy on `deleted`.** Supabase tests an UPDATE frame against the subscriber's SELECT policy using the _new_ row, so `deleted = false or uid = auth.uid()` drops the very frame that says the row is gone — for everyone but its owner, whose client keeps showing it until the next fetch. Publish the table, or narrow the policy, never both.

The published soft-delete tables carry no `deleted` clause in their SELECT policies, which is why removals propagate: the three upvotes read plain `uid = auth.uid()`, and `request_comment` plus the three link tables (`comment_phrase_link`, `playlist_phrase_link`, `phrase_tag`) read `using (true)` — a removed comment is a blanked tombstone and a link row is bare ids, so there is nothing to hide. Before adding a soft-deleted table to `supabase_realtime`, drop the `deleted` clause from its SELECT policy first.

**This is an intermediate state, and #793 is the way out.** The four tables holding user-written text — `phrase`, `phrase_translation`, `phrase_request`, `phrase_playlist` — narrow their SELECT policies to hide a removed row's content, so none of them can publish, so **archiving one of them reaches nobody else's device.** A client that already holds the row keeps rendering it until the person reloads the app, and `refetchOnMount: false` in `src/lib/query-client.ts` means navigating does not count as a reload. The rule above is a workaround for that, not a design: it makes you pick between hiding the content and announcing the removal. #793 removes the choice — a trigger moves the content into a sidecar table on archive, so the row that streams is an empty husk, the policy can stay open, and one flag does the whole job.

**A partial unique index only constrains the live rows.** `unique (a_id, b_id) where deleted = false` lets a removed link and its replacement coexist, so anyone can re-add a pair someone else removed. Two _live_ rows for the same pair are still rejected.

**`language.learners` and `language.phrases_to_learn` are kept by triggers.** Inserting, deleting, archiving or restoring a deck, or inserting or deleting a phrase, recounts that one language (`recount_language`). Seeds load with triggers off, so `seed-zzz.sql` recounts every language at the end; a seed file that adds decks or phrases needs nothing more. Users cannot write the counts or call the recount.

**A full reset-and-regenerate is three commands**: `pnpm db-reset && pnpm types && pnpm schema`.
