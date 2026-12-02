#!/usr/bin/env bash
#
# After an edit under .plans/, the cards and plan files must still hold.
#
# The failure mode this exists to stop: an agent edits a card or a plan by hand
# and breaks the card format or a rule (a card done with an item unverified, an
# agent's own verdict), and no one sees it until the board lies to the human.
#
# PostToolUse on every write tool: the edit has landed, so this cannot stop it.
# It runs jstack orders check on the kitchen and, when anything breaks, exits 2 so
# every breach and its fix go back to the agent. A Bash command counts when it
# names .plans.
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
. "$here/go/invoke.sh" "$0" "$@"
