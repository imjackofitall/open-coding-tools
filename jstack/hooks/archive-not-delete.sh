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
# Requirement: GATE-1 Nothing is deleted for good outside build output and scratch
# `rm -r`, `git clean` and `find -delete` MUST be refused unless every path is
# build output, dependencies or inside .scratch/. The refusal points at archive.
# Scenario: WHEN an agent runs `rm -rf src` THEN the gate refuses it.
# Scenario: WHEN an agent runs `rm -rf node_modules` THEN it goes through.
# Relied on: GATE-1 archive-not-delete.test.sh
set -uo pipefail
. "$(dirname "$0")/_common.sh"

case "$tool" in
  Bash) ;;
  Read|Grep|Glob|LS|Write|Edit|MultiEdit|NotebookEdit) exit 0 ;;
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

while IFS= read -r seg; do
  words=()
  read -r -a words <<<"$seg" || true
  find_command || continue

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
done < <(split_commands "$cmd")

exit 0
