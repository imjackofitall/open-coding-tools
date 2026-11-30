#!/usr/bin/env bash
#
# Tests for invariants-commit.sh, in a throwaway kitchen with the gate and
# invariants.ts where jstack sync puts them. Each case runs with Claude Code's
# tool name (Bash) and omp's (bash).
# Run: bash jstack/hooks/test/invariants-commit.test.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
k="$(cd "$here/../../.." && pwd)/.scratch/test/j8/invariants-commit"
rm -rf "$k" && mkdir -p "$k/kitchen/hooks" "$k/kitchen/invariants" "$k/src"
cp "$here/../invariants-commit.sh" "$here/../_common.sh" "$k/kitchen/hooks/"
cp "$here/../../invariants/invariants.ts" "$here/../../invariants/package.json" "$k/kitchen/invariants/"
printf '# Requirement: AB-1 The thing holds\n# Stated\n' >"$k/src/a.py"
g() { git -C "$k" -c user.name=t -c user.email=t@t "$@" >/dev/null 2>&1; }
g init -q && g add -A && g commit -qm base

n=0 fails=0
# check WANT COMMAND
check() {
  local name got err
  for name in Bash bash; do
    n=$((n + 1))
    err=$(jq -nc --arg t "$name" --arg cwd "$k" --arg c "$2" '{tool_name: $t, cwd: $cwd, tool_input: {command: $c}}' |
      CLAUDE_PROJECT_DIR="$k" bash "$k/kitchen/hooks/invariants-commit.sh" 2>&1 >/dev/null)
    got=$?
    # A crash also exits 2; only a refusal says Blocked.
    [ "$got" = 2 ] && [ "${err#Blocked:}" = "$err" ] && got="2 without a reason: $err"
    [ "$got" = "$1" ] || { fails=$((fails + 1)); echo "FAIL $name: want $1, got $got: $2"; }
  done
}

# Not a fix commit.
check 0 'git status'
check 0 'git commit -m "feat: a new thing"'
check 0 'git log --grep "fix: x"'
# A fix that names no requirement, or one the kitchen does not have.
check 2 'git commit -m "fix(cli): retry the sync"'
check 2 'git commit -m "fix: restores ZZ-9"'
check 2 "git add -A && git commit -m \"\$(cat <<'EOF'
fix: guard the edge

It broke on an empty list.
EOF
)\""
# A fix that names a known requirement.
check 0 'git commit -m "fix(cli): restores AB-1, the thing holds again"'
check 0 'git -C . commit -m "fix: AB-1 holds again"'
# A fix that adds a requirement: staged, or tracked and committed with -a.
printf '# Requirement: AB-2 The edge holds\n# Stated\n' >>"$k/src/a.py"
check 2 'git commit -m "fix: guard the edge"'
check 0 'git commit -am "fix: guard the edge"'
g add src/a.py
check 0 'git commit -m "fix: guard the edge"'

echo "invariants-commit: $((n - fails))/$n passed"
[ "$fails" = 0 ]
