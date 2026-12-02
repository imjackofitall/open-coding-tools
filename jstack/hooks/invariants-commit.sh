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
# Invariants knows, or when the change being committed adds a `Requirement:`
# line. Every other command passes. `invariants --commits A..B` holds the
# same rule over commits already made.
#
# Bash only.
#
# Requirement: GATE-7 A fix commit names the requirement it restores or adds one
# A `git commit` with a fix message MUST be refused when the message names no
# known requirement ID and the change it commits adds no Requirement block.
# Scenario: WHEN an agent commits "fix(cli): retry the sync" and nothing more THEN the gate refuses it and says how to name the requirement.
# Scenario: WHEN the message says "restores AB-1" or the staged change adds a Requirement block THEN the commit goes through.
# Relied on: GATE-7 invariants-commit.test.sh
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
. "$here/go/invoke.sh" "$0" "$@"
