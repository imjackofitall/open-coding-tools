#!/usr/bin/env bash
#
# Tests for no-paid-route.sh. Each case runs twice: with the Claude Code tool
# name (Bash, Write, Edit) and with omp's lower-case one.
# Run: bash jstack/hooks/test/no-paid-route.test.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
gate="$here/../no-paid-route.sh"
mkdir -p "$here/../../../.scratch/test/j3"
work="$(mktemp -d "$(cd "$here/../../.." && pwd)/.scratch/test/j3/no-paid-route-XXXXXX")"
trap 'rm -rf "$work"' EXIT
# Its own repo, so the gate finds this dir as the main checkout, not the real one.
git init -q "$work"
git -C "$work" -c user.name=test -c user.email=test@example.com commit -q --allow-empty -m init

n=0 fails=0
proj=$work
# check WANT TOOL TOOL_INPUT_JSON
check() {
  local want=$1 name got err
  for name in "$2" "$(tr '[:upper:]' '[:lower:]' <<<"$2")"; do
    n=$((n + 1))
    err=$(jq -nc --arg t "$name" --arg cwd "$proj" --argjson i "$3" '{tool_name: $t, cwd: $cwd, tool_input: $i}' |
      CLAUDE_PROJECT_DIR="$proj" bash "$gate" 2>&1 >/dev/null)
    got=$?
    # A crash also exits 2; only a refusal says Blocked.
    [ "$got" = 2 ] && [ "${err#Blocked:}" = "$err" ] && got="2 without a reason: $err"
    [ "$got" = "$want" ] || { fails=$((fails + 1)); echo "FAIL $name: want $want, got $got: $3"; }
  done
}
sh() { jq -nc --arg c "$1" '{command: $c}'; }
wf="$work/.github/workflows/ci.yml"
write() { jq -nc --arg f "$wf" --arg c "$1" '{file_path: $f, content: $c}'; }
edit() { jq -nc --arg f "$wf" --arg o "$1" --arg n "$2" '{file_path: $f, old_string: $o, new_string: $n}'; }
config() { printf '%s\n' "$@" >"$work/kitchen.config"; }

# No kitchen.config: nothing is approved.
check 2 Bash "$(sh 'gh workflow run windows.yml --ref main')"
check 2 Bash "$(sh 'gh -R me/repo workflow run windows.yml')"
check 2 Bash "$(sh 'git fetch && gh run rerun 123 --failed')"
check 2 Bash "$(sh 'gh api -X POST repos/me/repo/actions/workflows/ci.yml/dispatches -f ref=main')"
check 2 Bash "$(sh 'gh api -X POST repos/me/repo/actions/runs/123/rerun-failed-jobs')"
check 0 Bash "$(sh 'gh run list --limit 5 && gh workflow view ci.yml')"
check 2 Write "$(write $'jobs:\n  b:\n    runs-on: macos-latest\n')"
check 2 Write "$(write $'jobs:\n  b:\n    strategy:\n      matrix:\n        os: [ubuntu-latest, macos-14]\n')"
check 0 Write "$(write $'jobs:\n  b:\n    runs-on: [self-hosted, macOS]\n')"
check 2 Edit "$(edit 'runs-on: ubuntu-latest' 'runs-on: macos-15')"
check 2 Bash "$(sh $'cat > .github/workflows/mac.yml <<EOF\nruns-on: macos-latest\nEOF')"

# Approval covers only the action it names.
config '[budgets]' 'paid_routes_approved = ["workflow-run", { action = "hosted-macos", cap = "1 run, 10 minutes" }]'
check 0 Bash "$(sh 'gh workflow run windows.yml')"
check 0 Write "$(write $'runs-on: macos-latest\n')"
check 2 Bash "$(sh 'gh run rerun 123')"

# Cloud agents named in the config.
config '[budgets]' 'cloud_agent_commands = ["cursor-agent --cloud"]'
check 2 Bash "$(sh 'cursor-agent --cloud "fix the filter"')"
check 0 Bash "$(sh 'cursor-agent --help')"
config '[budgets]' 'cloud_agent_commands = ["cursor-agent --cloud"]' 'paid_routes_approved = ["cloud-agent"]'
check 0 Bash "$(sh 'cursor-agent --cloud "fix the filter"')"

# A config that does not parse approves nothing.
config '[budgets' 'paid_routes_approved = ["workflow-run"]'
check 2 Bash "$(sh 'gh workflow run windows.yml')"

# A station cannot approve itself: only the main checkout's config counts.
rm -f "$work/kitchen.config"
git -C "$work" worktree add -q "$work/stations/s1" -b slice/s1
printf '[budgets]\npaid_routes_approved = ["workflow-run"]\n' >"$work/stations/s1/kitchen.config"
proj="$work/stations/s1"
check 2 Bash "$(sh 'gh workflow run windows.yml')"
proj=$work

# Read-only tools pass; a tool the gate does not know is refused.
check 0 Read "$(jq -nc --arg f "$wf" '{file_path: $f}')"
check 2 WebFetch '{"url": "https://example.com"}'

echo "no-paid-route: $((n - fails))/$n passed"
[ "$fails" = 0 ]
