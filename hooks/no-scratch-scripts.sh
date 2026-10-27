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
# Two halves, both blocked:
#   1. Writing an executable script into a scratch directory.
#   2. Running an interpreter against a scratch path, or feeding one a heredoc.
#
# There is deliberately no escape hatch. A hatch the agent can invoke itself is
# not a constraint on the agent. When this hook blocks something that genuinely
# needs to happen, that is a decision for the user.
set -uo pipefail

input=$(cat)
tool=$(jq -r '.tool_name // empty' <<<"$input")

# Exit 2 blocks outside the permission flow: the reason on stderr goes to the
# agent as the blocking message, and the user is never prompted about it.
deny() {
  printf '%s\n' "$1" >&2
  exit 2
}

# Paths that are scratch space rather than the working tree.
SCRATCH_RE='(^|[[:space:]"'\''=(])(\$\{?TMPDIR\}?|\$\{?CLAUDE_JOB_DIR\}?|/tmp/|/private/tmp/|/private/var/folders/|/var/folders/|[^[:space:]"'\'']*/\.claude/jobs/)'
SCRIPT_EXT='js|mjs|cjs|ts|mts|cts|py|rb|pl|sh|bash|zsh|php|lua'
# For a file_path the extension ends the string; in a command line it is
# followed by whatever comes next (redirects, pipes, more arguments).
SCRIPT_RE="\.($SCRIPT_EXT)\$"
SCRIPT_IN_CMD_RE="\.($SCRIPT_EXT)([[:space:]\"'\`;|&)]|\$)"

case "$tool" in
  Write|Edit|MultiEdit|NotebookEdit)
    file=$(jq -r '.tool_input.file_path // empty' <<<"$input")
    [ -n "$file" ] || exit 0

    grep -qE "$SCRATCH_RE" <<<" $file" || exit 0
    grep -qE "$SCRIPT_RE" <<<"$file" || exit 0

    deny "Blocked: don't write throwaway scripts into scratch space ($file).
A one-off script in \$TMPDIR or the job dir leaves nothing reviewable and usually means a tool call is being routed around. Use the tool that does the job: Read/Grep/Glob to inspect files, Edit/Write to change them in the repo. If the work genuinely needs a script, commit it somewhere real (the project's own tools/ or scripts/ dir) so it can be read and reused."
    ;;

  Bash)
    cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
    [ -n "$cmd" ] || exit 0
    INTERP='(node|nodejs|bun|deno|tsx|ts-node|python|python3|ruby|perl|php|lua|osascript)'

    # 1. An interpreter pointed at a path in scratch space.
    while IFS= read -r seg; do
      grep -qE "(^|[[:space:]])$INTERP([[:space:]]|$)" <<<"$seg" || continue
      grep -qE "$SCRATCH_RE" <<<"$seg" || continue
      grep -qE "$SCRATCH_RE[^[:space:]\"']*$SCRIPT_IN_CMD_RE" <<<"$seg" || continue
      deny "Blocked: don't run one-off scripts out of scratch space.
This is the second half of the write-a-throwaway-script workaround: the script leaves nothing reviewable and usually means a tool call is being routed around. Use Read/Grep/Glob to inspect files and Edit/Write to change them. If the work genuinely needs a script, put it in the project's own tools/ or scripts/ dir so it can be read and reused."
    done < <(awk '{ gsub(/\|\||&&|;|\n/, "\n"); print }' <<<"$cmd")

    # 2. Same trick without the file: a heredoc piped straight into an interpreter.
    if grep -qE "(^|[[:space:]|(])$INTERP([[:space:]]+-)?[^|;&<]*<<-?[[:space:]]*['\"]?[A-Za-z_]" <<<"$cmd"; then
      deny "Blocked: don't pipe a heredoc program into an interpreter.
That is the same throwaway-script workaround with the file left out. Use the tool that does the job: Read/Grep/Glob to inspect, Edit/Write to change. If the work genuinely needs a script, put it in the project's tools/ or scripts/ dir."
    fi
    ;;
esac

exit 0
