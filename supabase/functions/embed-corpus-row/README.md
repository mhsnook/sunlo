# embed-corpus-row

This Edge Function writes `search_corpus` embeddings as the `corpus_writer` role. The migration `20261106120000_corpus_writer_role.sql` creates that role without a password. The role can read, insert and update `search_corpus` and nothing else. The function reads the source rows with the anon key. The search pipeline is described in the root `README.md`, "Search architecture".

If any of the three secrets below is missing, the function skips every call, so new and edited rows get no embedding.

## Setup

Do these steps once per database:

1. Make a password that is safe inside a URL, such as `openssl rand -hex 32`. Base64 output has `/` and `+`, which break the connection string in step 2. In the Supabase SQL editor, set it: `alter role corpus_writer password '<password>';`
2. Set the function's secrets. `CORPUS_WRITER_DB_URL` is the transaction pooler URL (Project Settings › Database › Connection string › Transaction pooler, port 6543), with the user `corpus_writer.<project-ref>`. The Cloudflare token needs the "Workers AI" template on the account that runs the `sunlo` Worker.

   ```bash
   supabase secrets set --project-ref <project-ref> \
     CORPUS_WRITER_DB_URL="postgresql://corpus_writer.<project-ref>:<password>@<pooler-host>:6543/postgres" \
     CLOUDFLARE_ACCOUNT_ID="<account-id>" \
     CLOUDFLARE_API_TOKEN="<token>"
   ```

If the function skipped calls before its secrets were set, `scripts/backfill-search-corpus.ts --skip-existing` embeds the rows it missed.

## Local development

Run the same `alter role` with `scripts/db-native.sh psql`, or with `psql` against local Supabase. Then add the three secrets to `supabase/functions/.env`, with `CORPUS_WRITER_DB_URL=postgresql://corpus_writer:<password>@supabase_db_sunlo-tanstack:5432/postgres`. That host is the database container's name, as the Edge Runtime container sees it.

Preview branches get no password and no secrets, so their embedder skips every call.
