#!/usr/bin/env bash
# The background form of the action's "Load cached images" and "Start
# Supabase" steps. Writes its exit status where wait.sh reads it.

(
	set -e
	if [ "$CACHE_HIT" = "true" ]; then
		bash "$(dirname "$0")/load-images.sh"
	fi
	supabase start -x "$SUPABASE_EXCLUDE"
)
echo $? > "$RUNNER_TEMP/supabase-start.exit"
