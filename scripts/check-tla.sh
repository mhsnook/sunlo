#!/usr/bin/env bash
# Model-checks the TLA+ specs in docs/specs with TLC, and checks that each
# committed rule table still matches its spec. Needs Java 11 or later.
set -euo pipefail
cd "$(dirname "$0")/../docs/specs"

VERSION=1.8.0
SHA256=05d7411488abe0abaa2a9f6c8cbb2a1cfa5003e25775b3b8e4c80999bb32f63e
JAR=../../node_modules/.cache/tla2tools/tla2tools-$VERSION.jar

if [ ! -f "$JAR" ]; then
	mkdir -p "$(dirname "$JAR")"
	curl -fsSL -o "$JAR.part" \
		"https://github.com/tlaplus/tlaplus/releases/download/v$VERSION/tla2tools.jar"
	mv "$JAR.part" "$JAR"
fi
echo "$SHA256  $JAR" | sha256sum -c --quiet -

META=$(mktemp -d)
trap 'rm -rf "$META"' EXIT

# tlc <config> <module>: prints TLC's output and returns its exit code.
tlc() {
	java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -nowarning -noGenerateSpecTE -workers auto \
		-metadir "$META/$1" -config "$1.cfg" "$2.tla" 2>&1 | grep -v '^Picked up'
	return "${PIPESTATUS[0]}"
}

echo "friendship: the production model must pass"
tlc friendship friendship >"$META/out.txt" || {
	cat "$META/out.txt"
	exit 1
}
grep 'distinct states found' "$META/out.txt"

echo "friendship: without the lock, LogIsValid must fail"
if tlc friendship-no-lock friendship >"$META/out.txt"; then
	cat "$META/out.txt"
	echo "The model no longer shows why the trigger takes a lock." >&2
	exit 1
fi
grep -q 'Invariant LogIsValid is violated' "$META/out.txt" || {
	cat "$META/out.txt"
	exit 1
}

# must_fail <config> <module> <invariant>: TLC must report that invariant.
must_fail() {
	if tlc "$1" "$2" >"$META/out.txt"; then
		cat "$META/out.txt"
		echo "$1: $3 passed, but the model must show it failing." >&2
		exit 1
	fi
	grep -q "Invariant $3 is violated" "$META/out.txt" || {
		cat "$META/out.txt"
		exit 1
	}
}

echo "friendship_answers (draft): the per-person design must pass"
tlc friendship_answers friendship_answers >"$META/out.txt" || {
	cat "$META/out.txt"
	exit 1
}
grep 'distinct states found' "$META/out.txt"

echo "friendship_answers (draft): without lastNoAt, ConsentRespected must fail"
must_fail friendship_answers-naive friendship_answers ConsentRespected

echo "friendship_answers (draft): ViewsAreRealMoments must fail"
must_fail friendship_answers-views friendship_answers ViewsAreRealMoments

echo "friendship: friendship.table.json must match the spec"
tlc friendship_table friendship_table >"$META/out.txt" || {
	cat "$META/out.txt"
	exit 1
}
node - "$META/out.txt" >"$META/table.json" <<'NODE'
const lines = require('node:fs').readFileSync(process.argv[2], 'utf8').split('\n')
const rules = lines
	.map((line) => line.match(/^<<"rule", "(\w+)", "(\w+)", "(\w+)", (TRUE|FALSE)>>$/))
	.filter(Boolean)
	.map(([, state, action, stored, offered]) => ({
		state,
		action,
		stored,
		offered: offered === 'TRUE',
	}))
	.sort((x, y) => `${x.state} ${x.action}`.localeCompare(`${y.state} ${y.action}`))
console.log(JSON.stringify(rules, null, '\t'))
NODE
if [ "${1:-}" = "--write" ]; then
	cp "$META/table.json" friendship.table.json
fi
diff -u friendship.table.json "$META/table.json" || {
	echo "Run scripts/check-tla.sh --write, then update friendship.ts to match." >&2
	exit 1
}
echo "All specs pass."
