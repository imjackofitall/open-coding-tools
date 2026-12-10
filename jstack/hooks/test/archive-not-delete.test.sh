#!/usr/bin/env bash
# archive-not-delete: refuses what deletes for good, lets through the allowed
# dirs. Each case runs as Claude Code (Bash) and as omp (bash).
set -u
here=$(cd "$(dirname "$0")" && pwd -P)
gate="$here/../archive-not-delete.sh"
repo=$(git -C "$here" rev-parse --show-toplevel)
mkdir -p "$repo/.scratch/test/j2"
tmp=$(mktemp -d "$repo/.scratch/test/j2/archive-not-delete-XXXXXX")
mkdir -p "$tmp/src/full" "$tmp/src/empty" "$tmp/build/out"
touch "$tmp/src/full/a.txt"

pass=0 fail=0
# check <want-exit> <tool> <command>
check() {
  local want=$1 tool=$2 cmd=$3 t got
  for t in "$tool" "$(tr '[:upper:]' '[:lower:]' <<<"$tool")"; do
    jq -nc --arg t "$t" --arg c "$cmd" --arg d "$tmp" \
      '{tool_name: $t, cwd: $d, tool_input: {command: $c, file_path: ($d + "/src/full/a.txt")}}' \
      | CLAUDE_PROJECT_DIR="$tmp" bash "$gate" 2>/dev/null
    got=$?
    if [ "$got" = "$want" ]; then pass=$((pass + 1)); else
      fail=$((fail + 1)); echo "FAIL [$t] want $want got $got: $cmd"
    fi
  done
}

# Refused.
check 2 Bash 'rm -rf src'
check 2 Bash 'rm -r src/full'
check 2 Bash 'rm -fr src'
check 2 Bash 'rm -R -f src'
check 2 Bash 'rm --recursive src'
check 2 Bash 'rm -rf .'
check 2 Bash 'rm -rf ~/x'
check 2 Bash 'rm -rf /etc'
check 2 Bash 'rm -rf $HOME'
check 2 Bash 'rm -rf build/../src'
check 2 Bash 'rm -rf .scratch'
check 2 Bash "rm -rf build \"src\""
check 2 Bash 'ls && rm -rf src'
check 2 Bash 'false || rm -rf src'
check 2 Bash 'echo hi; rm -rf src'
check 2 Bash 'sleep 1 & rm -rf src'
check 2 Bash 'echo $(rm -rf src)'
check 2 Bash '(cd src && rm -rf full)'
check 2 Bash 'cd build && rm -rf ../src'
check 2 Bash 'sudo rm -rf src'
check 2 Bash '/bin/rm -rf src'
check 2 Bash 'bash -c "rm -rf src"'
check 2 Bash 'ls src | xargs rm -rf'
check 2 Bash 'rmdir src/full'
check 2 Bash 'git clean -fdx'
check 2 Bash 'git -C src clean -fd'
check 2 Bash 'git clean -fd src'
check 2 Bash 'find src -name "*.txt" -delete'
check 2 Bash 'find . -delete'
check 2 Bash 'find -delete'
check 2 Bash 'find src -type f -exec rm {} \;'
check 2 WebFetch 'rm -rf build'

# Let through.
check 0 Bash 'rm -rf build'
check 0 Bash 'rm -rf build/out target node_modules'
check 0 Bash 'rm -rf apps/web/node_modules'
check 0 Bash 'rm -rf .scratch/test/x'
check 0 Bash 'cd build && rm -rf out'
check 0 Bash 'rm src/full/a.txt'
check 0 Bash 'rm -f src/full/a.txt'
check 0 Bash 'rmdir src/empty'
check 0 Bash 'git clean -n'
check 0 Bash 'git clean -ndx'
check 0 Bash 'git clean -fdx build'
check 0 Bash 'find build -name "*.o" -delete'
check 0 Bash 'find src -name "*.txt"'
check 0 Bash 'git commit -m "archive not delete"'
check 0 Bash 'ls -la 2>&1 | grep rm'
check 0 Write ''
check 0 Edit ''
check 0 Read ''
check 0 Grep ''
check 0 Glob ''
check 0 LS ''

rm -rf "$tmp"
echo "archive-not-delete: $pass passed, $fail failed"
[ "$fail" = 0 ]
