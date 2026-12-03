#!/usr/bin/env bash
#
# Name paths relative to the repo root in shell commands.
#
# `grep -n foo apps/web/lib/x.ts`, never
# `grep -n foo /Users/you/src/project/apps/web/lib/x.ts`. An
# absolute path is one the permission analyser cannot check against the read
# block, so it costs the user an approval prompt on top of the correction.
#
# Bash only, deliberately. The same rule applies to Read/Write/Edit, but it
# cannot be enforced there: the harness resolves file_path to an absolute path
# before the hook sees it, so a relative path the model typed and an absolute
# one it typed arrive identical. Wiring this to the file tools blocks every edit
# unconditionally. That half of the rule stays in CLAUDE.md.
#
# This is the complement of keep-paths-in-repo.sh, not a duplicate: that one
# stops paths that escape the tree, this one stops paths that are absolute while
# pointing back inside it.
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
. "$here/go/invoke.sh" "$0" "$@"
