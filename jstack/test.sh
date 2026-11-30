#!/usr/bin/env bash
# Run every jstack test suite: hooks/test/*.test.sh, and node --test over each folder's *.test.ts
# (cli, trail, orders, invariants, formal, and any folder added later). The display's own tests run with
# vitest from jstack/dashboard, so they are not here.
# One line per suite. A failing suite's full output goes to .scratch/test/jstack/<suite>.log.
# Exit 0 only when every suite passes.
set -uo pipefail
cd "$(dirname "$0")/.."
logs=.scratch/test/jstack
mkdir -p "$logs"
failed=0

# report <name> <exit code> <log>: one line for the suite.
report() {
  local name=$1 code=$2 log=$3 last
  last=$(grep -v '^[[:space:]]*$' "$log" | tail -n 1)
  if [ "$code" -eq 0 ]; then
    echo "PASS $name: $last"
    rm -f "$log"
  else
    echo "FAIL $name (exit $code): $last [log: $log]"
    failed=$((failed + 1))
  fi
}

for t in jstack/hooks/test/*.test.sh; do
  [ -e "$t" ] || continue
  name=${t#jstack/}
  log="$logs/$(printf '%s' "$name" | tr '/' '_').log"
  bash "$t" >"$log" 2>&1
  report "$name" $? "$log"
done

for dir in jstack/*/; do
  dir=${dir%/}
  [ "$dir" = jstack/dashboard ] && continue
  tests=()
  while IFS= read -r f; do tests+=("$f"); done < <(find "$dir" -name node_modules -prune -o -name '*.test.ts' -print | sort)
  [ "${#tests[@]}" -gt 0 ] || continue
  name="${dir#jstack/}/*.test.ts"
  log="$logs/${dir#jstack/}.log"
  # The summary's last line is the duration; the pass and fail counts read better.
  node --test --test-reporter=spec "${tests[@]}" >"$log" 2>&1
  code=$?
  printf '%s\n' "$(grep -E '^ℹ (pass|fail) ' "$log" | tr '\n' ' ')" >>"$log"
  report "$name" "$code" "$log"
done

[ "$failed" -eq 0 ]
