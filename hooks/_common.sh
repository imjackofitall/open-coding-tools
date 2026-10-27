# Shared setup for the PreToolUse hooks. Sourced, not run.
#
# Sets: input (raw hook JSON), tool, cwd, root. Defines deny.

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
