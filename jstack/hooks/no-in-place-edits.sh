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
# There is deliberately no escape hatch. A hatch the agent can invoke itself is
# not a constraint on the agent.
#
# Requirement: GATE-2 A tracked file changes only through the edit tools
# `sed -i`, `perl -i`, `ruby -i`, and a redirect or `tee` onto a tracked file
# MUST be refused. A redirect to a new or untracked file goes through.
# Scenario: WHEN an agent runs `sed -i s/a/b/ README.md` THEN the gate refuses it.
# Relied on: GATE-2 no-in-place-edits.test.sh
set -uo pipefail
. "$(dirname "$0")/_common.sh"

case "$(tr '[:upper:]' '[:lower:]' <<<"$tool")" in
  bash) ;;
  read|grep|glob|ls|write|edit|multiedit|notebookedit) exit 0 ;;
  *) deny "Blocked: no-in-place-edits does not know the tool '$tool', so it refuses it." ;;
esac

cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
[ -n "$cmd" ] || exit 0

ROUTE='Change the file with the Edit tool (or Write for a whole new file), so the change is visible, fails loudly when the text is not there, and is tracked by the harness.'

# True when the path exists and git tracks it.
tracked() {
  local p=$1
  case "$p" in ''|'$'*|'&'*|/dev/*) return 1 ;; esac
  [ "${p#/}" = "$p" ] && p="$cwd/$p"
  [ -f "$p" ] || return 1
  git -C "$(dirname "$p")" ls-files --error-unmatch -- "$(basename "$p")" >/dev/null 2>&1
}

# One command per line: fd duplications (2>&1) and quotes dropped, parens
# turned to spaces, then split on the control operators.
segments=$(sed -E 's/[0-9]*>&[0-9-]+/ /g; s/&>/>/g; s/>\|/>/g' <<<"$cmd" \
  | tr -d "\"'" \
  | awk '{ gsub(/\|\||&&|;|\||&|\$\(|`/, "\n"); print }' \
  | tr '()' '  ')

while IFS= read -r seg; do
  words=()
  read -r -a words <<<"$seg" || true
  n=${#words[@]}
  [ "$n" -gt 0 ] || continue

  # A redirect over a tracked file, whatever the command.
  while IFS= read -r target; do
    target=${target#"${target%%[!>[:space:]]*}"}
    tracked "$target" && deny "Blocked: the redirect onto $target overwrites a tracked file from the shell.
$ROUTE"
  done < <(grep -oE '>[[:space:]]*[^[:space:]<>]+' <<<"$seg")

  # Step past wrappers to the command that actually runs.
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
  [ "$i" -lt "$n" ] || continue
  bin=${words[i]##*/}
  bin=${bin#\\}

  for a in "${words[@]:i+1}"; do
    case "$bin" in
      cd)
        case "$a" in
          -) ;;
          /*) cwd=$a ;;
          *) cwd="$cwd/$a" ;;
        esac
        break
        ;;
      sed|gsed)
        case "$a" in
          --in-place*) ;;
          --*|[!-]*) continue ;;
          *i*) ;;
          *) continue ;;
        esac
        deny "Blocked: $bin $a edits files in place.
$ROUTE"
        ;;
      perl|ruby)
        # -M, -m, -I and -r take a module or path that may contain an i.
        case "$a" in
          -[MmIr]*|--*|[!-]*) continue ;;
          *i*) ;;
          *) continue ;;
        esac
        deny "Blocked: $bin $a edits files in place.
$ROUTE"
        ;;
      tee)
        case "$a" in -*|*'>'*) continue ;; esac
        tracked "$a" && deny "Blocked: tee onto $a overwrites a tracked file from the shell.
$ROUTE"
        ;;
      *) break ;;
    esac
  done
done <<<"$segments"

exit 0
