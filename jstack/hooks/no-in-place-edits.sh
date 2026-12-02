#!/usr/bin/env bash
#
# Files change through the edit tools, not the shell.
#
# The failure mode this exists to stop: an agent rewrites a file with
# `sed -i`, `perl -pi -e` or `cat > file`, the harness never sees a diff, the
# other gates never see a write, and a bad pattern quietly mangles the file.
# The Edit tool shows the change, fails loudly when the text is not there, and
# leaves the file tracked by the harness.
#
# Refused: `sed -i`, `perl -i`/`-pi`, `ruby -i` on anything, and a shell
# redirect (`>`, `>>`) or `tee` onto a file that exists and git tracks. A
# redirect to a new or untracked file (output, logs, .scratch/) is fine.
#
# Chained commands (&&, ||, ;, |, &, $(...)) are judged one command at a time.
# Bash only. Write and Edit are the route this points to. Any other tool fails
# closed unless it only reads.
#
# Requirement: GATE-2 A tracked file changes only through the edit tools
# `sed -i`, `perl -i`, `ruby -i`, and a redirect or `tee` onto a tracked file
# MUST be refused. A redirect to a new or untracked file goes through.
# Scenario: WHEN an agent runs `sed -i s/a/b/ README.md` THEN the gate refuses it.
# Relied on: GATE-2 no-in-place-edits.test.sh
case $0 in */*) here=${0%/*} ;; *) here=. ;; esac
. "$here/go/invoke.sh" "$0" "$@"
