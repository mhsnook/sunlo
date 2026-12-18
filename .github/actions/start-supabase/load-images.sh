#!/usr/bin/env bash
# Loads the cached image files, several at a time. An image that fails to
# load is not fatal: `supabase start` pulls whatever is missing.
set -uo pipefail

find "$SUPABASE_IMAGES_DIR" -name '*.tar' -print0 |
	xargs -0 -P 4 -n 1 docker load --input ||
	echo "::warning::Some cached Supabase images did not load; the CLI pulls them."
