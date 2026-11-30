#!/usr/bin/env bash
#
# A reply that states run, queue, push or build state must rest on a command
# run this turn.
#
# The failure mode this exists to stop: the agent ends a turn with "tests
# passed" or "pushed to main" from memory, a guess, or an earlier turn, and the
# user acts on it. A Stop hook sees the final reply; a PreToolUse hook never
# does, which is why this one is not a gate on a tool call.
#
# It takes the final reply, finds the state words in it, and blocks the stop
# unless a Bash call in the same turn ran a command that could show each one.
# It blocks once: when stop_hook_active is set the agent has already been told,
# and a second block would loop.
#
# There is deliberately no escape hatch.
#
# Requirement: GATE-5 A reply claims run, push or build state only with a command behind it
# A final reply that states such a state MUST be blocked once unless a Bash
# call in the same turn could show it.
# Scenario: WHEN a reply says "tests passed" and no test ran this turn THEN the stop is blocked.
# Relied on: GATE-5 status-claim.test.sh
set -uo pipefail
. "$(dirname "$0")/_common.sh"

[ "$(jq -r '.stop_hook_active // false' <<<"$input")" = "true" ] && exit 0

# Each state word and the commands that could show it, as an extended regex
# matched case-insensitively against this turn's Bash commands.
evidence_for() {
  local psx='(^|[[:space:];&|/(])ps [a-z]'
  case "$1" in
    passed|failed|green|red)
      printf '%s' "test|check|lint|spec|build|make|cargo|swift|xcodebuild|tsc|pytest|vitest|jest|playwright|gh (run|pr)|$psx" ;;
    pushed) printf '%s' 'git (push|status|log|ls-remote|fetch|rev-parse)|gh (pr|run)' ;;
    queued) printf '%s' "queue|gh (run|workflow|pr)|$psx" ;;
    merged) printf '%s' "git (merge|log|branch|status|rebase)|gh pr|$psx" ;;
    built) printf '%s' "build|make|cargo|swift|xcodebuild|tsc|vite|webpack|gradle|ninja|$psx" ;;
    deployed) printf '%s' "deploy|vercel|wrangler|kubectl|fly |gh (run|workflow)|$psx" ;;
  esac
}

transcript=$(jq -r '.transcript_path // empty' <<<"$input")
entries='[]'
if [ -n "$transcript" ] && [ -r "$transcript" ]; then
  # Skip a line that does not parse, such as one being written right now.
  entries=$(jq -nRc '[inputs | fromjson? | select(.type == "user" or .type == "assistant")]' <"$transcript")
fi

# The turn starts after the last user entry that is a prompt rather than a
# tool result.
turn=$(jq -c '
  ([to_entries[]
    | select(.value.type == "user" and (.value.isMeta | not)
        and ((.value.message.content | type) == "string"
          or any(.value.message.content[]?; .type != "tool_result")))
    | .key] | last // -1) as $start
  | .[$start + 1:]' <<<"$entries")

# Claude Code hands over the final reply; the transcript may not have it yet.
reply=$(jq -r '.last_assistant_message // empty' <<<"$input")
if [ -z "$reply" ]; then
  reply=$(jq -r '
    ([to_entries[] | select(.value.type == "user") | .key] | last // -1) as $u
    | .[$u + 1:][] | select(.type == "assistant")
    | .message.content | if type == "string" then . else .[]? | select(.type == "text") | .text end' <<<"$turn")
fi
[ -n "$reply" ] || exit 0

cmds=$(jq -r '.[] | select(.type == "assistant") | .message.content[]?
  | select(.type == "tool_use" and ((.name // "") | ascii_downcase) == "bash")
  | .input.command // empty' <<<"$turn")

# ponytail: whole-word match, so "not pushed" and a quoted word count as claims.
# The block is once per stop, so a false hit costs one extra reply.
words=$(grep -oiwE 'passed|failed|green|red|pushed|queued|merged|built|deployed' <<<"$reply" \
  | tr '[:upper:]' '[:lower:]' | sort -u)
[ -n "$words" ] || exit 0

missing=""
for w in $words; do
  grep -qiE "$(evidence_for "$w")" <<<"$cmds" || missing="$missing $w"
done
[ -n "$missing" ] || exit 0

jq -nc --arg r "Blocked: the reply says${missing}, but no command run this turn could show it.
Run the command that shows the state (the tests, the build, git status or git log, gh run, ps) and cite its output, or take the claim out of the reply." \
  '{decision: "block", reason: $r}'
exit 0
