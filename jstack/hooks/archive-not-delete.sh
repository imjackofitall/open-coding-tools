#!/usr/bin/env bash
#
# Archive rather than delete.
#
# The failure mode this exists to stop: an agent clears a path with `rm -rf`,
# `git clean`, or `find ... -delete`, and work that was never committed is gone
# for good. The kitchen's `archive <path>` verb moves the path aside instead
# (psstack: `ps archive <path>`, into work/archive/<date>/), so a wrong call
# costs a `mv` back, not the work.
#
# Refused: `rm -r`/`-R`/`-rf`/`-fr`/`--recursive`, `rmdir` on a non-empty dir,
# `git clean` (a dry run with -n is fine), and `find` with `-delete` or
# `-exec rm`. Each is fine on paths under build output, dependencies or
# scratch: target/, build/, node_modules/, or inside .scratch/ (not .scratch
# itself, which holds notes and reviews).
#
# Chained commands (&&, ||, ;, |, &, $(...)) are judged one command at a time.
# Bash only. Write and Edit never delete. Any other tool fails closed unless it
# only reads.
#
# There is deliberately no escape hatch. A hatch the agent can invoke itself is
# not a constraint on the agent.
#
# Requirement: GATE-1 Nothing is deleted for good outside build output and scratch
# `rm -r`, `git clean` and `find -delete` MUST be refused unless every path is
# build output, dependencies or inside .scratch/. The refusal points at archive.
# Scenario: WHEN an agent runs `rm -rf src` THEN the gate refuses it.
# Scenario: WHEN an agent runs `rm -rf node_modules` THEN it goes through.
# Relied on: GATE-1 archive-not-delete.test.sh
set -uo pipefail
. "$(dirname "$0")/_common.sh"

case "$(tr '[:upper:]' '[:lower:]' <<<"$tool")" in
  bash) ;;
  read|grep|glob|ls|write|edit|multiedit|notebookedit) exit 0 ;;
  *) deny "Blocked: archive-not-delete does not know the tool '$tool', so it refuses it." ;;
esac

cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
[ -n "$cmd" ] || exit 0

refuse() {
  deny "Blocked: $1 deletes $2 for good.
Move it aside with the kitchen's \`archive <path>\` verb instead (psstack: \`ps archive <path>\`), so it can be brought back. Deleting is only fine under target/, build/, node_modules/ or inside .scratch/."
}

# True when a path is safe to delete: inside the repo and under target/,
# build/, node_modules/, or inside .scratch/.
allowed() {
  local p=$1 rel part scratch=0 parts
  case "$p" in ''|'~'*|'$'*) return 1 ;; esac
  [ "${p#/}" = "$p" ] && p="$cwd/$p"
  case "$p" in
    "$root"/*) rel=${p#"$root"/} ;;
    *) return 1 ;;
  esac
  case "/$rel/" in */../*) return 1 ;; esac
  IFS=/ read -r -a parts <<<"$rel"
  for part in "${parts[@]}"; do
    case "$part" in ''|.) continue ;; esac
    [ "$scratch" = 1 ] && return 0
    case "$part" in
      target|build|node_modules) return 0 ;;
      .scratch) scratch=1 ;;
    esac
  done
  return 1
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

  # Arguments, less redirects and their targets.
  args=()
  skip=0
  for a in "${words[@]:i+1}"; do
    [ "$skip" = 1 ] && { skip=0; continue; }
    case "$a" in
      *'>'|*'<') skip=1; continue ;;
      *'>'*|*'<'*) continue ;;
    esac
    args+=("$a")
  done

  case "$bin" in
    cd)
      case "${args[0]:-}" in
        ''|-) ;;
        /*) cwd=${args[0]} ;;
        *) cwd="$cwd/${args[0]}" ;;
      esac
      ;;

    rm)
      rec=0 opts=1 targets=()
      for a in ${args[@]+"${args[@]}"}; do
        if [ "$opts" = 1 ]; then
          case "$a" in
            --) opts=0; continue ;;
            --recursive) rec=1; continue ;;
            --*) continue ;;
            -*[rR]*) rec=1; continue ;;
            -*) continue ;;
          esac
        fi
        targets+=("$a")
      done
      [ "$rec" = 1 ] || continue
      [ "${#targets[@]}" -gt 0 ] || refuse "rm -r" "whatever it is handed"
      for t in "${targets[@]}"; do
        allowed "$t" || refuse "rm -r" "$t"
      done
      ;;

    rmdir)
      for a in ${args[@]+"${args[@]}"}; do
        case "$a" in -*) continue ;; esac
        p=$a
        [ "${p#/}" = "$p" ] && p="$cwd/$p"
        [ -d "$p" ] && [ -n "$(ls -A "$p" 2>/dev/null)" ] || continue
        allowed "$a" || refuse "rmdir on a non-empty dir" "$a"
      done
      ;;

    find)
      del=0 in_roots=1 prev="" roots=()
      for a in ${args[@]+"${args[@]}"}; do
        if [ "$in_roots" = 1 ]; then
          case "$a" in
            -H|-L|-P) continue ;;
            -*|'!'|'\') in_roots=0 ;;
            *) roots+=("$a"); continue ;;
          esac
        fi
        [ "$a" = -delete ] && del=1
        case "$prev" in
          -exec|-execdir|-ok|-okdir) [ "${a##*/}" = rm ] && del=1 ;;
        esac
        prev=$a
      done
      [ "$del" = 1 ] || continue
      [ "${#roots[@]}" -gt 0 ] || roots=(.)
      for r in "${roots[@]}"; do
        allowed "$r" || refuse "find with -delete or -exec rm" "what it finds under $r"
      done
      ;;

    git)
      # Find the subcommand past git's own options.
      j=0 sub=""
      while [ "$j" -lt "${#args[@]}" ]; do
        case "${args[j]}" in
          -C|-c|--git-dir|--work-tree|--namespace) j=$((j + 2)) ;;
          -*) j=$((j + 1)) ;;
          *) sub=${args[j]}; break ;;
        esac
      done
      [ "$sub" = clean ] || continue
      dry=0 skip=0 paths=()
      for a in "${args[@]:j+1}"; do
        [ "$skip" = 1 ] && { skip=0; continue; }
        case "$a" in
          --dry-run) dry=1 ;;
          -e|--exclude) skip=1 ;;
          --*) ;;
          -*n*) dry=1 ;;
          -*) ;;
          *) paths+=("$a") ;;
        esac
      done
      [ "$dry" = 1 ] && continue
      [ "${#paths[@]}" -gt 0 ] || refuse "git clean" "every untracked file"
      for p in "${paths[@]}"; do
        allowed "$p" || refuse "git clean" "$p"
      done
      ;;
  esac
done <<<"$segments"

exit 0
