#!/usr/bin/env bash
# status-claim.sh: a reply that states run, queue, push or build state is
# blocked unless a Bash call this turn could show it. Every case runs with a
# Claude Code transcript (tool name Bash) and an omp-style one (bash).
set -uo pipefail
cd "$(dirname "$0")/../../.."
hook=jstack/hooks/status-claim.sh
mkdir -p .scratch/test/j4
dir=$(mktemp -d .scratch/test/j4/status-claim-XXXXXX)
trap 'rm -rf "$dir"' EXIT
fails=0

# One transcript line per argument: u:<prompt>, r:<tool result>, b:<bash command>, t:<assistant text>.
transcript() {
  local f=$1 name=$2 line; shift 2
  : >"$f"
  for line in "$@"; do
    case "$line" in
      u:*) jq -nc --arg s "${line#u:}" '{type:"user",message:{content:$s}}' ;;
      r:*) jq -nc --arg s "${line#r:}" '{type:"user",message:{content:[{type:"tool_result",content:$s}]}}' ;;
      b:*) jq -nc --arg n "$name" --arg s "${line#b:}" '{type:"assistant",message:{content:[{type:"tool_use",name:$n,input:{command:$s}}]}}' ;;
      t:*) jq -nc --arg s "${line#t:}" '{type:"assistant",message:{content:[{type:"text",text:$s}]}}' ;;
    esac >>"$f"
  done
}

# expect <block|allow> <label> <last_assistant_message or ""> <stop_hook_active> <transcript lines...>
expect() {
  local want=$1 label=$2 reply=$3 active=$4 name out code got; shift 4
  for name in Bash bash; do
    transcript "$dir/t.jsonl" "$name" "$@"
    out=$(jq -nc --arg t "$dir/t.jsonl" --arg r "$reply" --argjson a "$active" \
      '{hook_event_name:"Stop",transcript_path:$t,stop_hook_active:$a} + (if $r == "" then {} else {last_assistant_message:$r} end)' \
      | bash "$hook")
    code=$?
    got=allow
    [ "$(jq -r '.decision // empty' <<<"$out" 2>/dev/null)" = block ] && got=block
    if [ "$code" -ne 0 ] || [ "$got" != "$want" ]; then
      echo "FAIL [$name] $label: want $want, got $got (exit $code)"
      fails=$((fails + 1))
    fi
  done
}

expect block "claim with no Bash call this turn, test ran last turn" "Tests passed." false \
  "u:run the tests" "b:npm test" "r:ok" "t:Tests passed." "u:now tidy up" "t:Tests passed."
expect allow "claim with the test run this turn" "All 12 tests passed." false \
  "u:run the tests" "b:npm test" "r:ok" "t:All 12 tests passed."
expect block "push claim backed only by a test run" "Pushed to main." false \
  "u:ship it" "b:npm test" "r:ok" "t:Pushed to main."
expect allow "push claim backed by git push" "Pushed to main." false \
  "u:ship it" "b:git push origin main" "r:ok" "t:Pushed to main."
expect block "one of two claims unbacked" "Built and deployed." false \
  "u:ship it" "b:npm run build" "r:ok" "t:Built and deployed."
expect block "claim read from the transcript when the input has no reply" "" false \
  "u:ship it" "b:ls" "r:ok" "t:CI is green."
expect allow "second stop after a block" "Tests passed." true \
  "u:run the tests" "t:Tests passed."
expect allow "reply with no state word" "Renamed the helper." false \
  "u:rename it" "t:Renamed the helper."
expect allow "word inside a longer word" "Rendered the page; the build is credited." false \
  "u:render" "t:Rendered the page."

[ "$fails" -eq 0 ] && echo "status-claim: all cases pass" || { echo "status-claim: $fails failed"; exit 1; }
