#!/usr/bin/env bash
# orders-check.sh: after an edit under .plans/, a failing orders check goes back
# to the agent (exit 2, the breaches and their fixes on stderr); an edit
# elsewhere, a read, or a clean check passes.
set -uo pipefail
cd "$(dirname "$0")/../../.." || exit 1
hook=jstack/hooks/orders-check.sh
mkdir -p .scratch/test/j4
k=$(mktemp -d "$PWD/.scratch/test/j4/orders-check-XXXXXX") || exit 1
trap 'rm -rf "$k" "$k.err"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git init -q --template= "$k" &&
  git -C "$k" config user.name Test &&
  git -C "$k" config user.email test@example.com || exit 1
mkdir -p "$k/.plans/studio/cards"
printf -- '---\ntitle: Studio\nprefix: PS\nstatus: active\n---\n# Studio\n' >"$k/.plans/studio/README.md"
unset CLAUDE_PROJECT_DIR
fails=0

# expect <code> <label> <tool> <key> <value> [is_error]
expect() {
  local want=$1 label=$2 tool=$3 key=$4 value=$5 code
  jq -nc --arg t "$tool" --arg k "$key" --arg v "$value" --arg c "$k" --argjson failed "${6:-false}" \
    '{hook_event_name:"PostToolUse",tool_name:$t,tool_input:{($k):$v},tool_response:{is_error:$failed},cwd:$c}' | bash "$hook" 2>"$k.err" >/dev/null
  code=$?
  if [ "$code" -ne "$want" ]; then
    echo "FAIL $label: want exit $want, got $code: $(cat "$k.err")"
    fails=$((fails + 1))
  fi
}

# A card with no front matter: an edit under .plans/ is told the breach and its fix.
printf 'no front matter\n' >"$k/.plans/studio/cards/PS-1.md"
expect 2 "edit leaving a broken card" Write file_path "$k/.plans/studio/cards/PS-1.md"
grep -q "card format" "$k.err" || { echo "FAIL the refusal names the fix: $(cat "$k.err")"; fails=$((fails + 1)); }
expect 2 "relative path, omp tool name" edit file_path ".plans/studio/README.md"
expect 2 "Bash naming .plans" Bash command "mv x .plans/studio/cards/PS-1.md"
expect 0 "edit outside .plans" Write file_path "$k/src/main.ts"
expect 0 "a read" Read file_path "$k/.plans/studio/README.md"
expect 0 "Bash not naming .plans" Bash command "ls plans"

rm "$k/.plans/studio/cards/PS-1.md"
expect 0 "edit once the card is gone" Write file_path "$k/.plans/studio/README.md"

# Real proposals: one incomplete and another clean, both structurally sound.
. jstack/hooks/_native
jstack_native_path "$PWD/jstack" jstack || exit 1
propose_card() {
  JSTACK_ROOT="$PWD" "$_jstack_bin" card propose studio --kitchen "$k" --agent executive-chef "$@" >/dev/null
}
propose_card --title "Incomplete editor proposal" || exit 1
propose_card --title "Keep the editor size" --body "Keep the size when a saved project is opened." \
  --slice "Reopen a saved editor fixture" --priority P1 \
  --estimate 0.3-0.7 --confidence 3 --why "Like the previous editor state change" \
  --check "Restores the saved width" --command "bun test editor.test.ts -t test-1" \
  --check "Restores the saved height" --command "bun test editor.test.ts -t test-2" \
  --check "Uses default size without saved state" --command "bun test editor.test.ts -t test-3" \
  --check "Keeps the size after switching projects" --command "bun test editor.test.ts -t test-4" \
  --check "Uses the updated size on reopen" --command "bun test editor.test.ts -t test-5" || exit 1

expect 2 "direct edit of an incomplete proposal" edit file_path "./.plans/studio/cards/PS-1.md"
grep -q 'write already landed' "$k.err" && grep -q 'card-checks: .*PS-1\.md' "$k.err" ||
  { echo "FAIL lint names the finding and confirms the write landed: $(cat "$k.err")"; fails=$((fails + 1)); }
expect 0 "clean proposal while another card is incomplete" Write file_path "$k/.plans/studio/cards/PS-2.md"
expect 0 "unrelated plan write" Write file_path ".plans/studio/README.md"
expect 0 "card read" Read file_path ".plans/studio/cards/PS-1.md"
expect 0 "failed card write" Edit file_path ".plans/studio/cards/PS-1.md" true
expect 0 "missing card" Write file_path ".plans/studio/cards/PS-3.md"
expect 0 "structurally clean Bash event" Bash command "mv x .plans/studio/cards/PS-1.md"

[ "$fails" -eq 0 ] && echo "orders-check: all cases pass"
[ "$fails" -eq 0 ]
