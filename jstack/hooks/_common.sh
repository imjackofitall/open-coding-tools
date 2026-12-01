# Shared setup for the hooks. Sourced, not run.
#
# Sets: input (raw hook JSON), tool, cwd, root. Defines deny, split_commands
# and find_command.
#
# There is deliberately no escape hatch in any hook. A hatch the agent can
# invoke itself is not a constraint on the agent. When a hook blocks something
# that genuinely needs to happen, that is a decision for the user, not a comment
# the agent writes to talk its way past the check.

input=$(cat)
tool=$(jq -r '.tool_name // empty' <<<"$input")
cwd=$(jq -r '.cwd // empty' <<<"$input")
[ -n "$cwd" ] || cwd=$PWD
root=${CLAUDE_PROJECT_DIR:-$cwd}

# omp names its tools in lower case (bash, write, edit). Fold them onto Claude
# Code's names so every hook matches one spelling.
case "$(printf '%s' "$tool" | tr '[:upper:]' '[:lower:]')" in
  bash) tool=Bash ;;
  write) tool=Write ;;
  edit) tool=Edit ;;
  multiedit) tool=MultiEdit ;;
  notebookedit) tool=NotebookEdit ;;
  read) tool=Read ;;
  grep) tool=Grep ;;
  glob) tool=Glob ;;
  ls) tool=LS ;;
esac

# Print a shell command one command per line: fd duplications (2>&1) and
# quotes dropped, parens turned to spaces, then split on the control operators.
split_commands() {
  sed -E 's/[0-9]*>&[0-9-]+/ /g; s/&>/>/g; s/>\|/>/g' <<<"$1" \
    | tr -d "\"'" \
    | awk '{ gsub(/\|\||&&|;|\||&|\$\(|`/, "\n"); print }' \
    | tr '()' '  '
}

# Step past wrappers in the array words to the command that actually runs. Sets
# i to its index and bin to its bare name; fails when there is none.
find_command() {
  local n=${#words[@]}
  i=0
  while [ "$i" -lt "$n" ]; do
    case "${words[i]}" in
      '{'|'!'|then|do|else|if|while|until|*=*) i=$((i + 1)) ;;
      sudo|command|builtin|exec|nohup|time|nice|env|xargs|bash|sh|zsh|dash)
        i=$((i + 1))
        while [ "$i" -lt "$n" ]; do
          case "${words[i]}" in
            -I|-n|-P|-L|-d|-E|-s|-u|-g) i=$((i + 2)) ;;
            -*|*=*) i=$((i + 1)) ;;
            *) break ;;
          esac
        done
        ;;
      *) break ;;
    esac
  done
  [ "$i" -lt "$n" ] || return 1
  bin=${words[i]##*/}
  bin=${bin#\\}
}

# Exit 2 blocks outside the permission flow: the reason on stderr goes to the
# agent as the blocking message, and the user is never prompted about it.
#
# A reason over 4 KB floods the agent's context. Cut it, keep the whole text in
# .scratch/hooks/<ts>.log, and end the cut text with that path.
#
# Requirement: GATE-6 A gate's reason over 4 KB is cut and kept whole in a log
# A reason over 4 KB MUST reach the agent cut to 4 KB, ending with the path of
# .scratch/hooks/<ts>.log, which holds the whole text.
# Scenario: WHEN a gate refuses with a 10 KB reason THEN the agent gets 4 KB and the path, and the log holds all of it.
# Relied on: GATE-6 output-cap.test.sh
HOOK_OUTPUT_MAX=4096
deny() {
  local msg=$1 rel log tail cut
  if [ "$(printf '%s' "$msg" | LC_ALL=C wc -c)" -le "$HOOK_OUTPUT_MAX" ]; then
    printf '%s\n' "$msg" >&2
    exit 2
  fi
  rel=".scratch/hooks/$(date +%Y%m%dT%H%M%S)-$$.log"
  log="$root/$rel"
  if mkdir -p "${log%/*}" 2>/dev/null && printf '%s\n' "$msg" >"$log" 2>/dev/null; then
    tail="
[cut at 4 KB; full text in $rel]"
  else
    tail="
[cut at 4 KB; the full text could not be written to $rel]"
  fi
  # Cut by bytes, then drop a multibyte character the cut split in half.
  cut=$(printf '%s' "$msg" | head -c $((HOOK_OUTPUT_MAX - ${#tail} - 8)) | iconv -c -f UTF-8 -t UTF-8 2>/dev/null)
  printf '%s%s\n' "$cut" "$tail" >&2
  exit 2
}
