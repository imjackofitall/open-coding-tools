#!/usr/bin/env bash
#
# Keep searches inside the repo and off the repo root.
#
# Two corrections this enforces: "stop running commands which will search
# outside of the repo", and "dont read envs". The second is not about any
# particular --include filter being wrong, it is that the user should not have
# to audit the filter each time to satisfy himself that .env.local is out of
# reach. A hook audits it every time, for free.
#
# Root a search at apps/, packages/, docs/, supabase/, tests/ or a named file.
# Never at /, ~, $HOME, .., or a bare dot. A bare dot also drags in .next build
# output, which has already returned a 3.3MB result from a one-line grep.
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

# Exit 2 blocks outside the permission flow: the reason on stderr goes to the
# agent as the blocking message, and the user is never prompted about it.
deny() {
  printf '%s\n' "$1" >&2
  exit 2
}

REASON='Blocked: scope the search. Root it at apps/, packages/, docs/, supabase/, tests/ or a named file, and name the extensions (--include=*.ts). Never / or ~ or .. (outside the repo), and never a bare . or the repo root, which looks able to reach .env files and drags in .next build output.'

# Split on control operators so each command in a chain is judged on its own.
segments=$(awk '{ gsub(/\|\||&&|;|\|/, "\n"); print }' <<<"$cmd")

while IFS= read -r seg; do
  seg="${seg#"${seg%%[![:space:]]*}"}"
  [ -n "$seg" ] || continue

  read -r -a words <<<"$seg" || true
  [ "${#words[@]}" -gt 0 ] || continue
  bin="${words[0]##*/}"

  case "$bin" in
    find) ;;
    grep|egrep|fgrep|rg|ag|ack)
      # Only a recursive search takes a directory root worth checking.
      # The r can sit anywhere in a combined flag, so -rn and -nr both count.
      grep -qE '(^|[[:space:]])-[a-zA-Z]*[rR][a-zA-Z]*([[:space:]]|$)' <<<"$seg" || continue
      ;;
    *) continue ;;
  esac

  # For the grep family the first non-flag word is the pattern, not a path, so a
  # pattern that starts with a slash (a route like /admin?tab=leads) is not a
  # search root. find's first non-flag word genuinely is the root, so it judges
  # from the first.
  skip_pattern=0
  [ "$bin" = "find" ] || skip_pattern=1

  prev=""
  for arg in "${words[@]:1}"; do
    # A redirect target is not a search root: `2> /dev/null` splits into two
    # words and the second one starts with a slash.
    case "$prev" in
      *'>') prev=$arg; continue ;;
    esac
    prev=$arg

    case "$arg" in
      -*|--*) continue ;;
    esac

    if [ "$skip_pattern" = 1 ]; then
      skip_pattern=0
      continue
    fi

    case "$arg" in
      # Pseudo-filesystems are not the working tree (same carve-out as
      # no-shell-reads.sh), and a URL is not a directory.
      /dev/*|/proc/*|/sys/*) continue ;;
      *://*|*'?'*|*=*) continue ;;
    esac

    case "$arg" in
      /|/*)
        # An absolute path inside the repo is the other hook's business.
        case "$arg" in
          "$root"|"$root"/*) continue ;;
        esac
        deny "$REASON (searching $arg)"
        ;;
      '~'|'~/'*|'$HOME'*|'${HOME}'*)
        deny "$REASON (searching $arg)"
        ;;
      ..|../*)
        deny "$REASON (searching $arg)"
        ;;
      .|./)
        deny "$REASON (rooted at the repo root)"
        ;;
    esac
  done
done <<<"$segments"

exit 0
