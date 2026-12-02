#!/usr/bin/env bash
#
# Refuse a command that starts a paid run, unless the chef has approved it.
#
# The kitchen runs free beyond GitHub Pro. The Actions allowance is one per
# account, shared by every kitchen, and hosted macOS minutes cost about ten
# times Linux. Cloud agents are paid too. So a cook never starts one of these
# on its own say-so (jstack interface §5, jstack/where-to-cook.md "When to use the cloud").
#
# Actions this gate knows, and the name the chef approves each by:
#
#   workflow-run   gh workflow run, or a POST to a .../dispatches endpoint
#   run-rerun      gh run rerun, or a .../rerun endpoint
#   hosted-macos   a hosted macOS label (macos-latest, macos-14 ...) added to a
#                  workflow file; [self-hosted, macOS] is the free route
#   cloud-agent    any command listed in [budgets] cloud_agent_commands
#
# Approval lives in kitchen.config (TOML) as [budgets] paid_routes_approved: a
# list of action names, or of tables { action = "...", cap = "..." }. The cap is
# for the chef; this gate cannot meter money. No file, or a file that does not
# parse, means nothing is approved.
#
# The config is read from the main checkout, not the session's own worktree,
# so a cook cannot approve itself by editing its station's copy.
#
# Tool names are case-insensitive (Claude Code says Bash, omp says bash). A tool
# this gate does not know is refused unless it is read-only.
#
# Spending money is the chef's call.
#
# Requirement: GATE-3 No paid run starts without the chef's approval
# A workflow run, rerun, hosted macOS label or cloud agent command MUST be
# refused unless kitchen.config in the main checkout approves that action.
# Scenario: WHEN an agent runs `gh workflow run ci.yml` with nothing approved THEN the gate refuses it.
# Relied on: GATE-3 no-paid-route.test.sh
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
. "$here/go/invoke.sh" "$0" "$@"
