#!/usr/bin/env bash
#
# Ban the "write a throwaway script into a scratch dir and run it" workaround.
#
# The failure mode this exists to stop: a tool call is inconvenient or blocked,
# so a one-off .js/.py gets written into $TMPDIR or the job scratch dir and run
# with node/python to do the job a tool call should have done. It leaves no
# reviewable artifact, skips the harness's file tracking, and routes around the
# other hooks rather than fixing the call.
#
# Blocks running an interpreter against a scratch path, or feeding one a
# heredoc. Writing the script there in the first place is already stopped by
# keep-paths-in-repo.sh, which blocks every write outside the tree.
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
. "$here/go/invoke.sh" "$0" "$@"
