#!/usr/bin/env bash
# Waits for the stack that the start-supabase action started with
# `background: true`, prints its log, and fails if the start failed.
set -euo pipefail

exit_file="$RUNNER_TEMP/supabase-start.exit"
for _ in $(seq 1 600); do
	[ -f "$exit_file" ] && break
	sleep 1
done

cat "$RUNNER_TEMP/supabase-start.log"
if [ ! -f "$exit_file" ]; then
	echo "Supabase did not start within 10 minutes." >&2
	exit 1
fi
exit "$(cat "$exit_file")"
