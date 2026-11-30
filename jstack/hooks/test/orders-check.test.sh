#!/usr/bin/env bash
# orders-check.sh: after an edit under .plans/, a failing orders check goes back
# to the agent (exit 2, the breaches and their fixes on stderr); an edit
# elsewhere, a read, or a clean check passes.
set -uo pipefail
cd "$(dirname "$0")/../../.."
hook=jstack/hooks/orders-check.sh
k=$PWD/.scratch/test/j4/orders-check
rm -rf "$k" && mkdir -p "$k/.plans/studio/cards"
printf -- '---\ntitle: Studio\nprefix: PS\nstatus: active\n---\n# Studio\n' >"$k/.plans/studio/README.md"
unset CLAUDE_PROJECT_DIR
fails=0

# expect <code> <label> <tool> <key> <value>
expect() {
  local want=$1 label=$2 tool=$3 key=$4 value=$5 code
  jq -nc --arg t "$tool" --arg k "$key" --arg v "$value" --arg c "$k" \
    '{hook_event_name:"PostToolUse",tool_name:$t,tool_input:{($k):$v},cwd:$c}' | bash "$hook" 2>"$k.err" >/dev/null
  code=$?
  if [ "$code" -ne "$want" ]; then
    echo "FAIL $label: want exit $want, got $code: $(cat "$k.err")"
    fails=$((fails + 1))
  fi
}

# No board yet: an edit under .plans/ is told the fix.
expect 2 "edit with no board" Write file_path "$k/.plans/studio/README.md"
grep -q "board --write" "$k.err" || { echo "FAIL the refusal names the fix: $(cat "$k.err")"; fails=$((fails + 1)); }
expect 2 "relative path, omp tool name" edit file_path ".plans/studio/README.md"
expect 2 "Bash naming .plans" Bash command "mv x .plans/studio/cards/PS-1.md"
expect 0 "edit outside .plans" Write file_path "$k/src/main.ts"
expect 0 "a read" Read file_path "$k/.plans/studio/README.md"
expect 0 "Bash not naming .plans" Bash command "ls plans"

node jstack/orders/orders.ts board --write --kitchen "$k" >/dev/null
expect 0 "edit once the board is written" Write file_path "$k/.plans/studio/README.md"

[ "$fails" -eq 0 ] && echo "orders-check: all cases pass"
[ "$fails" -eq 0 ]
