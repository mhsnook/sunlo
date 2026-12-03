# embed-corpus-row

This Edge Function writes `search_corpus` embeddings as the `corpus_writer` role. The migration `20261106120000_corpus_writer_role.sql` creates that role without a password. The role can read, insert and update `search_corpus` and nothing else. The function reads the source rows with the anon key. The search pipeline is described in the root `README.md`, "Search architecture".

Until the role has a password and the function has its connection string, the function skips every call, so new and edited rows get no embedding.

## Production setup

Do these steps once per database:

1. Make a password that is safe inside a URL, such as `openssl rand -hex 32`. Base64 output has `/` and `+`, which break the connection string in step 2. In the Supabase SQL editor, set it: `alter role corpus_writer password '<password>';`
2. Save the transaction pooler URL as an Edge Function secret (Project Settings › Database › Connection string › Transaction pooler, port 6543), with the user `corpus_writer.<project-ref>`:

   ```bash
   supabase secrets set --project-ref <project-ref> CORPUS_WRITER_DB_URL="postgresql://corpus_writer.<project-ref>:<password>@<pooler-host>:6543/postgres"
   ```

3. Delete the old `search` Edge Function, which the Worker's `/api/search` replaced. Removing its folder from the repo may not undeploy it:

   ```bash
   supabase functions delete search --project-ref <project-ref>
   ```

4. Run `scripts/backfill-search-corpus.ts --skip-existing` against production, to embed any rows written before step 2.

## Local development

Run the same `alter role` with `scripts/db-native.sh psql`, or with `psql` against local Supabase. Then add `CORPUS_WRITER_DB_URL=postgresql://corpus_writer:<password>@supabase_db_sunlo-tanstack:5432/postgres` to `supabase/functions/.env`. That host is the database container's name, as the Edge Runtime container sees it.

Preview branches get no password and no secret, so their embedder skips every call, as it does without the Cloudflare keys.
