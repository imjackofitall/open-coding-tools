#!/usr/bin/env bash
#
# A fix commit names the requirement it restores, or adds one.
#
# The failure mode this exists to stop: a bug gets a special case or a retry,
# the commit says "fix", and nothing says what should have held. It breaks the
# same way again. A fix that names its requirement (CARD-3) points at the rule
# and the test that holds it now; one that names none is a bandaid.
#
# Checked: a `git commit` whose message, given in the command (-m or a heredoc),
# starts `fix:` or `fix(<scope>):`. It passes when the message names an ID that
# invariants.ts knows, or when the change being committed adds a `Requirement:`
# line. Every other command passes. `invariants.ts --commits A..B` holds the
# same rule over commits already made.
#
# Bash only. There is deliberately no escape hatch.
#
# Requirement: GATE-7 A fix commit names the requirement it restores or adds one
# A `git commit` with a fix message MUST be refused when the message names no
# known requirement ID and the change it commits adds no Requirement block.
# Scenario: WHEN an agent commits "fix(cli): retry the sync" and nothing more THEN the gate refuses it and says how to name the requirement.
# Scenario: WHEN the message says "restores AB-1" or the staged change adds a Requirement block THEN the commit goes through.
# Relied on: GATE-7 invariants-commit.test.sh
set -uo pipefail
. "$(dirname "$0")/_common.sh"

[ "$tool" = Bash ] || exit 0
cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
grep -qE '(^|[;&|(`[:space:]])git([[:space:]]+-[cC][[:space:]]+[^[:space:]]+)*[[:space:]]+commit([[:space:]]|$)' <<<"$cmd" || exit 0
grep -qE "(^|[\"'=[:space:]])fix(\([^)]*\))?!?:" <<<"$cmd" || exit 0

inv="$(cd "$(dirname "$0")/.." && pwd)/invariants/invariants.ts"
[ -f "$inv" ] || deny "Blocked: $inv is missing, so this gate cannot tell which requirements exist. Restore it from jstack (jstack sync)."
# It exits 1 when any requirement fails; the list is still good.
ids=$({ node "$inv" --json 2>/dev/null || true; } | jq -r 'if .data == null then error("no data") else .data.requirements[].id end' 2>/dev/null) ||
  deny "Blocked: node $inv --json gave no requirement list, so this gate cannot check this fix commit. Run it to see why."

# An ID the message names that the kitchen knows.
named=$(grep -oE '(^|[^A-Za-z0-9])[A-Z][A-Z0-9]*-[0-9]+' <<<"$cmd" | grep -oE '[A-Z][A-Z0-9]*-[0-9]+$' | sort -u)
[ -n "$named" ] && [ -n "$ids" ] && grep -Fxq -f <(printf '%s\n' "$named") <<<"$ids" && exit 0

# Or a Requirement line the commit adds: staged, or every tracked change with -a.
if grep -qE '[[:space:]](--all|-[A-Za-z]*a[A-Za-z]*)([[:space:]]|$)' <<<"$cmd"; then
  diff=$(git -C "$cwd" diff HEAD -U0 2>/dev/null)
else
  diff=$(git -C "$cwd" diff --cached -U0 2>/dev/null)
fi
grep -v '^+++' <<<"$diff" | grep -qE '^\+.*Requirement:[[:space:]]+[A-Z][A-Z0-9]*-[0-9]+' && exit 0

deny "Blocked: a fix names the requirement it restores (invariants, not bandaids). This message names no requirement ID the kitchen knows, and the commit adds no Requirement block.
Put the ID in the message, e.g. \"fix(cli): restores SYNC-1, an edited copy is never overwritten\", or add the missing \`Requirement: <ID> <Name>\` block and its test to this commit.
\`node $inv\` lists the IDs. If the fix restores nothing a requirement states, it is a bandaid: find the rule it breaks."
