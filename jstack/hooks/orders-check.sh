#!/usr/bin/env bash
#
# After an edit under .plans/, the cards, plan files and board must still hold.
#
# The failure mode this exists to stop: an agent edits a card or a plan by hand,
# breaks the card format or a rule (a card done with an item unverified, an
# agent's own verdict), or leaves the board in .plans/README.md out of date, and
# no one sees it until the board lies to the human.
#
# PostToolUse on every write tool: the edit has landed, so this cannot stop it.
# It runs orders.ts check on the kitchen and, when anything breaks, exits 2 so
# every breach and its fix go back to the agent. A Bash command counts when it
# names .plans.
#
# There is deliberately no escape hatch.
set -uo pipefail
. "$(dirname "$0")/_common.sh"

case "$tool" in
  Write|Edit|MultiEdit|NotebookEdit)
    file=$(jq -r '.tool_input.file_path // .tool_input.notebook_path // empty' <<<"$input")
    [ "${file#/}" = "$file" ] && file="$cwd/$file"
    case "$file" in
      "$root"/.plans/*) ;;
      *) exit 0 ;;
    esac
    ;;
  Bash)
    cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
    grep -qE '(^|[^[:alnum:]_])\.plans([/[:space:]"'\'';|&)]|$)' <<<"$cmd" || exit 0
    [ -d "$root/.plans" ] || exit 0
    ;;
  *) exit 0 ;;
esac

out=$(node "$(dirname "$0")/../orders/orders.ts" check --kitchen "$root" 2>&1)
[ $? -eq 0 ] && exit 0
deny "The orders check fails after that edit under .plans/. Fix each one:
$out"
