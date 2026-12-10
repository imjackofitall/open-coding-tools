#!/usr/bin/env bash
# A reason over 4 KB is cut, the whole text goes to
# .scratch/hooks/<ts>.log under the root, and the cut text ends with that path.
# Driven through relative-paths.sh, whose reason echoes the path it caught.
# Each case runs with a Claude Code payload (Bash) and an omp one (bash).
set -uo pipefail
cd "$(dirname "$0")/../../.."
hook=jstack/hooks/relative-paths.sh
mkdir -p .scratch/test/j4
dir=$(mktemp -d .scratch/test/j4/output-cap-XXXXXX)
trap 'rm -rf "$dir"' EXIT
mkdir -p "$dir/root"
root="$PWD/$dir/root"
fails=0
fail() { echo "FAIL [$1] $2"; fails=$((fails + 1)); }

long="src/$(printf 'é%.0s' $(seq 3000))/x.ts"

for name in Bash bash; do
  rm -rf "$root/.scratch"

  # Short reason: passed through whole, nothing logged.
  jq -nc --arg n "$name" --arg c "cat $root/src/a.ts" '{tool_name:$n,tool_input:{command:$c}}' \
    | CLAUDE_PROJECT_DIR=$root bash "$hook" 2>"$dir/err"
  code=$?
  [ "$code" -eq 2 ] || fail "$name" "short reason: exit $code, want 2"
  grep -qx 'Use: src/a.ts' "$dir/err" || fail "$name" "short reason lost its text"
  [ ! -e "$root/.scratch/hooks" ] || fail "$name" "short reason wrote a log"

  # Long reason: cut to 4 KB, valid UTF-8, ends with the log path, log has it all.
  jq -nc --arg n "$name" --arg c "cat $root/$long" '{tool_name:$n,tool_input:{command:$c}}' \
    | CLAUDE_PROJECT_DIR=$root bash "$hook" 2>"$dir/err"
  code=$?
  [ "$code" -eq 2 ] || fail "$name" "long reason: exit $code, want 2"
  size=$(LC_ALL=C wc -c <"$dir/err")
  [ "$size" -le 4096 ] || fail "$name" "long reason is $size bytes"
  iconv -f UTF-8 -t UTF-8 "$dir/err" >/dev/null 2>&1 || fail "$name" "cut split a character"
  rel=$(tail -1 "$dir/err" | sed -n 's/.*full text in \(\.scratch\/hooks\/[^]]*\.log\)\]$/\1/p')
  [ -n "$rel" ] || fail "$name" "cut text does not end with the log path"
  grep -qF "Use: $long" "$root/$rel" 2>/dev/null || fail "$name" "log is missing the full reason"
done

[ "$fails" -eq 0 ] && echo "output-cap: all cases pass" || { echo "output-cap: $fails failed"; exit 1; }
