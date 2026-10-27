#!/usr/bin/env bash
#
# Name paths relative to the repo root in shell commands.
#
# `grep -n foo apps/booking-ui/lib/x.ts`, never
# `grep -n foo /Users/you/src/app/apps/web/lib/x.ts`. An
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
#
# There is deliberately no escape hatch.
set -uo pipefail

input=$(cat)
[ "$(jq -r '.tool_name // empty' <<<"$input")" = "Bash" ] || exit 0
cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
[ -n "$cmd" ] || exit 0

cwd=$(jq -r '.cwd // empty' <<<"$input")
[ -n "$cwd" ] || cwd=$PWD
root=${CLAUDE_PROJECT_DIR:-$cwd}

# $CLAUDE_PROJECT_DIR is how a hook command legitimately names the root, and an
# export of it is how this hook gets tested.
stripped=${cmd//\$CLAUDE_PROJECT_DIR/}
stripped=${stripped//CLAUDE_PROJECT_DIR=/}

case "$stripped" in
  *"$root"/*) ;;
  *) exit 0 ;;
esac

hit=$(grep -oE "$root/[^[:space:]\"'\`;|&)]*" <<<"$stripped" | head -1)
[ -n "$hit" ] || exit 0

# Exit 2 blocks outside the permission flow: the reason on stderr goes to the
# agent as the blocking message, and the user is never prompted about it.
printf '%s\n' "Blocked: use the repo-relative path, not the absolute one.
Use: ${hit#"$root"/}
Run from the repo root and name the path from there. An absolute path is also one the permission analyser cannot check against the read block, so it costs an approval prompt." >&2
exit 2
