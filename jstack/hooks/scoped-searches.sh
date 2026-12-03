#!/usr/bin/env bash
#
# Keep searches inside the repo and off the repo root.
#
# Two corrections this enforces: "stop running commands which will search
# outside of the repo", and "dont read envs". The second is not about any
# particular --include filter being wrong, it is that the user should not have
# to audit the filter each time to satisfy themselves that .env.local is out of
# reach. A hook audits it every time, for free.
#
# Root a search at src/, apps/, packages/, docs/, tests/ or a named file.
# Never at /, ~, $HOME, .., or a bare dot. A bare dot also drags in .next build
# output, which has already returned a 3.3MB result from a one-line grep.
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
. "$here/go/invoke.sh" "$0" "$@"
