#!/usr/bin/env bash
# no-in-place-edits: refuses shell edits to tracked files, lets through writes
# to new or untracked ones. Each case runs as Claude Code (Bash) and as omp
# (bash).
set -u
here=$(cd "$(dirname "$0")" && pwd -P)
gate="$here/../no-in-place-edits.sh"
repo=$(git -C "$here" rev-parse --show-toplevel)
mkdir -p "$repo/.scratch/test/j2"
tmp=$(mktemp -d "$repo/.scratch/test/j2/no-in-place-edits-XXXXXX")
mkdir -p "$tmp/sub"
git -C "$tmp" init -q
echo a >"$tmp/tracked.txt"
echo a >"$tmp/sub/deep.txt"
echo a >"$tmp/loose.txt"
git -C "$tmp" add tracked.txt sub/deep.txt

pass=0 fail=0
# check <want-exit> <tool> <command>
check() {
  local want=$1 tool=$2 cmd=$3 t got
  for t in "$tool" "$(tr '[:upper:]' '[:lower:]' <<<"$tool")"; do
    jq -nc --arg t "$t" --arg c "$cmd" --arg d "$tmp" \
      '{tool_name: $t, cwd: $d, tool_input: {command: $c, file_path: ($d + "/tracked.txt")}}' \
      | CLAUDE_PROJECT_DIR="$tmp" bash "$gate" 2>/dev/null
    got=$?
    if [ "$got" = "$want" ]; then pass=$((pass + 1)); else
      fail=$((fail + 1)); echo "FAIL [$t] want $want got $got: $cmd"
    fi
  done
}

# Refused.
check 2 Bash "sed -i '' 's/a/b/' tracked.txt"
check 2 Bash 'sed -i.bak s/a/b/ loose.txt'
check 2 Bash 'sed -Ei s/a/b/ tracked.txt'
check 2 Bash 'gsed --in-place s/a/b/ tracked.txt'
check 2 Bash "perl -pi -e 's/a/b/' tracked.txt"
check 2 Bash 'perl -i -pe s/a/b/ tracked.txt'
check 2 Bash 'ruby -i -pe 1 tracked.txt'
check 2 Bash 'echo b > tracked.txt'
check 2 Bash 'echo b >tracked.txt'
check 2 Bash 'echo b >> tracked.txt'
check 2 Bash 'echo b >| tracked.txt'
check 2 Bash 'cmd 2> tracked.txt'
check 2 Bash "cat > tracked.txt <<'EOF'"
check 2 Bash 'echo b | tee tracked.txt'
check 2 Bash 'echo b > sub/deep.txt'
check 2 Bash 'cd sub && echo b > deep.txt'
check 2 Bash "echo b > $tmp/tracked.txt"
check 2 Bash 'ls; sed -i s/a/b/ tracked.txt'
check 2 Bash 'git status && sed -i s/a/b/ tracked.txt'
check 2 Bash 'find . -name x | xargs sed -i s/a/b/'
check 2 Bash 'bash -c "sed -i s/a/b/ tracked.txt"'
check 2 Bash 'x=$(echo b > tracked.txt)'
check 2 Agent 'echo b > new.txt'

# Let through.
check 0 Bash 'echo b > new.txt'
check 0 Bash 'echo b > loose.txt'
check 0 Bash 'echo b >> .scratch/log.txt'
check 0 Bash 'ls > /dev/null 2>&1'
check 0 Bash 'cmd 2>&1 | tee out.log'
check 0 Bash 'sed -n 1,5p tracked.txt'
check 0 Bash 'sed -e s/a/b/ tracked.txt > new.txt'
check 0 Bash "perl -MList::Util -e 'print 1'"
check 0 Bash 'ruby -ruri -e 1'
check 0 Bash 'cat tracked.txt'
check 0 Bash 'grep -i a tracked.txt'
check 0 Write ''
check 0 Edit ''
check 0 Read ''
check 0 Grep ''
check 0 Glob ''
check 0 LS ''

rm -rf "$tmp"
echo "no-in-place-edits: $pass passed, $fail failed"
[ "$fail" = 0 ]
