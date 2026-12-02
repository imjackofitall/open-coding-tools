#!/usr/bin/env bash
#
# Archive rather than delete.
#
# The failure mode this exists to stop: an agent clears a path with `rm -rf`,
# `git clean`, or `find ... -delete`, and work that was never committed is gone
# for good. The kitchen's `archive <path>` verb moves the path aside instead
# (psstack: `ps archive <path>`, into work/archive/<date>/), so a wrong call
# costs a `mv` back, not the work.
#
# Refused: `rm -r`/`-R`/`-rf`/`-fr`/`--recursive`, `rmdir` on a non-empty dir,
# `git clean` (a dry run with -n is fine), and `find` with `-delete` or
# `-exec rm`. Each is fine on paths under build output, dependencies or
# scratch: target/, build/, node_modules/, or inside .scratch/ (not .scratch
# itself, which holds notes and reviews).
#
# Chained commands (&&, ||, ;, |, &, $(...)) are judged one command at a time.
# Bash only. Write and Edit never delete. Any other tool fails closed unless it
# only reads.
#
# Requirement: GATE-1 Nothing is deleted for good outside build output and scratch
# `rm -r`, `git clean` and `find -delete` MUST be refused unless every path is
# build output, dependencies or inside .scratch/. The refusal points at archive.
# Scenario: WHEN an agent runs `rm -rf src` THEN the gate refuses it.
# Scenario: WHEN an agent runs `rm -rf node_modules` THEN it goes through.
# Relied on: GATE-1 archive-not-delete.test.sh
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
. "$here/go/invoke.sh" "$0" "$@"
