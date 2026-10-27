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
#
# There is deliberately no escape hatch. A hatch the agent can invoke itself is
# not a constraint on the agent. When this hook blocks something that genuinely
# needs to happen, that is a decision for the user, not a comment the agent
# writes to talk its way past the check.
set -uo pipefail

input=$(cat)
tool=$(jq -r '.tool_name // empty' <<<"$input")
cwd=$(jq -r '.cwd // empty' <<<"$input")
[ -n "$cwd" ] || cwd=$PWD

root=${CLAUDE_PROJECT_DIR:-$cwd}

# Exit 2 blocks outside the permission flow: the reason on stderr goes to the
# agent as the blocking message, and the user is never prompted about it.
deny() {
  printf '%s\n' "$1" >&2
  exit 2
}

# Resolve ~, make relative paths absolute, collapse . and .., and follow the two
# macOS symlinks that would otherwise make an in-tree comparison miss (/tmp and
# /var both live under /private).
normalise() {
  local p=$1 seg out="" oldifs
  case "$p" in
    '~') p=$HOME ;;
    '~/'*) p="$HOME/${p#\~/}" ;;
  esac
  [ "${p#/}" = "$p" ] && p="$cwd/$p"
  case "$p" in
    /tmp|/tmp/*|/var|/var/*) p="/private$p" ;;
  esac

  oldifs=$IFS
  set -f
  IFS=/
  for seg in $p; do
    case "$seg" in
      ''|'.') ;;
      '..') out=${out%/*} ;;
      *) out="$out/$seg" ;;
    esac
  done
  IFS=$oldifs
  set +f
  printf '%s' "${out:-/}"
}

root=$(normalise "$root")

# The three places the harness keeps steering writes towards, each with the
# in-repo destination that should have been used instead.
where_instead() {
  case "$1" in
    */.claude/projects/*/memory*)
      printf '%s' "Memories live in this repo, in .claude/memory/. Follow the store's conventions there (feedback_*/project_*/reference_*, frontmatter, a line in MEMORY.md)." ;;
    */.claude/jobs/*|/private/tmp/*|/private/var/folders/*|*TMPDIR*|*CLAUDE_JOB_DIR*)
      printf '%s' "Temp and intermediate files go in .scratch/tmp/, inside the repo. The agent's own job tmp dir is invisible to the user; anything under the repo can be inspected." ;;
    *)
      printf '%s' "Ad-hoc files go in .scratch/ (notes, throwaway output), never outside the working tree. Check .scratch/ first: an empty placeholder with the intended name is often already there." ;;
  esac
}

case "$tool" in
  Write|Edit|MultiEdit|NotebookEdit)
    file=$(jq -r '.tool_input.file_path // .tool_input.notebook_path // empty' <<<"$input")
    [ -n "$file" ] || exit 0

    abs=$(normalise "$file")
    case "$abs" in
      "$root"|"$root"/*) exit 0 ;;
    esac

    deny "Blocked: $abs is outside the repo ($root).
$(where_instead "$abs")"
    ;;

  Bash)
    cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
    [ -n "$cmd" ] || exit 0

    # mktemp allocates on the system tmp drive without ever naming a path, so
    # the writer and redirect patterns below cannot see it. Pointing it back
    # into the tree with -p/--tmpdir is fine.
    if grep -qE '(^|[[:space:]|(;&`$])mktemp([[:space:])|;&`]|$)' <<<"$cmd" \
      && ! grep -qF '.scratch' <<<"$cmd"; then
      deny "Blocked: mktemp allocates on the system tmp drive, outside the repo.
Temp and intermediate files go in .scratch/tmp/, inside the repo, where the user can inspect them. Name the file yourself under .scratch/tmp/ instead."
    fi

    # Only commands that create or change files are interesting; a `ls /tmp` is
    # nobody's problem.
    WRITERS='(mkdir|touch|tee|cp|mv|install|rsync|ln)'
    # The leading boundary is load-bearing: without it the /tmp/ branch matches
    # inside .scratch/tmp/, which is the destination this hook is steering to.
    BOUNDARY='(^|[[:space:]"'\''=(])'
    OUTSIDE="$BOUNDARY"'(\$\{?TMPDIR\}?|\$\{?CLAUDE_JOB_DIR\}?|/tmp/|/private/tmp/|/var/folders/|/private/var/folders/|~?/?[^[:space:]"'\'']*/\.claude/(jobs|projects)/)'

    hit=""
    if grep -qE "(^|[[:space:]|(;&])$WRITERS([[:space:]]+-[^[:space:]]+)*[[:space:]]+[^|;&]*$OUTSIDE" <<<"$cmd"; then
      hit=$(grep -oE "$OUTSIDE[^[:space:]\"'\`;|&)]*" <<<"$cmd" | head -1)
    elif grep -qE '>>?[[:space:]]*'"$OUTSIDE" <<<"$cmd"; then
      hit=$(grep -oE '>>?[[:space:]]*'"$OUTSIDE[^[:space:]\"'\`;|&)]*" <<<"$cmd" | head -1)
    fi
    [ -n "$hit" ] || exit 0

    # Strip the redirect operator and the boundary character the match carried.
    hit=$(printf '%s' "$hit" | tr -d '>' )
    hit="${hit#"${hit%%[![:space:]]*}"}"

    deny "Blocked: writing to $hit puts the file outside the repo, where the user cannot see it.
$(where_instead "$(normalise "$hit")")"
    ;;
esac

exit 0
