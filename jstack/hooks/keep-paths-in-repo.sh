#!/usr/bin/env bash
#
# Keep every file the agent writes inside the working tree.
#
# The failure mode this exists to stop: the harness suggests an absolute path
# somewhere outside the repo (its own memory directory under
# ~/.claude/projects/<slug>/memory, its per-job tmp dir under ~/.claude/jobs,
# or plain /tmp), the agent takes the suggestion, and the file lands where the
# user cannot see it. Memories, notes, scratch scripts and intermediate output
# all belong in the repo:
#
#   memories        .claude/memory/
#   ad-hoc notes    .scratch/
#   temp files      .scratch/tmp/
#
# Reads are untouched. Only writes are blocked, because a write outside the
# tree is the one that goes missing.
#
# Note this cannot ban absolute paths outright: Read, Write and Edit require
# them. What it enforces is that the path, once resolved, is under the repo.
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
. "$here/go/invoke.sh" "$0" "$@"
