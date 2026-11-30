#!/usr/bin/env bash
# Run every jstack test suite: hooks/test/*.test.sh and */test_*.py.
# One line per suite. A failing suite's full output goes to .scratch/test/jstack/<suite>.log.
# Exit 0 only when every suite passes.
set -uo pipefail
cd "$(dirname "$0")/.."
logs=.scratch/test/jstack
mkdir -p "$logs"
failed=0

for t in jstack/hooks/test/*.test.sh jstack/*/test_*.py; do
  [ -e "$t" ] || continue
  name=${t#jstack/}
  log="$logs/$(printf '%s' "$name" | tr '/' '_').log"
  case "$t" in
    *.py) python3 "$t" >"$log" 2>&1 ;;
    *) bash "$t" >"$log" 2>&1 ;;
  esac
  code=$?
  last=$(grep -v '^[[:space:]]*$' "$log" | tail -n 1)
  if [ "$code" -eq 0 ]; then
    echo "PASS $name: $last"
    rm -f "$log"
  else
    echo "FAIL $name (exit $code): $last [log: $log]"
    failed=$((failed + 1))
  fi
done

[ "$failed" -eq 0 ]
