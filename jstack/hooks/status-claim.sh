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
# Requirement: GATE-5 A reply claims run, push or build state only with a command behind it
# A final reply that states such a state MUST be blocked once unless a Bash
# call in the same turn could show it.
# Scenario: WHEN a reply says "tests passed" and no test ran this turn THEN the stop is blocked.
# Relied on: GATE-5 status-claim.test.sh
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
. "$here/go/invoke.sh" "$0" "$@"
