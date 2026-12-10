#!/usr/bin/env bash
#
# Tests for no-telemetry.sh. Each case runs twice: with the Claude Code tool
# name (Bash, Write, Edit) and with omp's lower-case one.
# Run: bash jstack/hooks/test/no-telemetry.test.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
gate="$here/../no-telemetry.sh"
mkdir -p "$here/../../../.scratch/test/j3"
work="$(mktemp -d "$(cd "$here/../../.." && pwd)/.scratch/test/j3/no-telemetry-XXXXXX")"
trap 'rm -rf "$work"' EXIT

n=0 fails=0
# check WANT TOOL TOOL_INPUT_JSON
check() {
  local want=$1 name got err
  for name in "$2" "$(tr '[:upper:]' '[:lower:]' <<<"$2")"; do
    n=$((n + 1))
    err=$(jq -nc --arg t "$name" --arg cwd "$work" --argjson i "$3" '{tool_name: $t, cwd: $cwd, tool_input: $i}' |
      CLAUDE_PROJECT_DIR="$work" bash "$gate" 2>&1 >/dev/null)
    got=$?
    # A crash also exits 2; only a refusal says Blocked.
    [ "$got" = 2 ] && [ "${err#Blocked:}" = "$err" ] && got="2 without a reason: $err"
    [ "$got" = "$want" ] || { fails=$((fails + 1)); echo "FAIL $name: want $want, got $got: $3"; }
  done
}
sh() { jq -nc --arg c "$1" '{command: $c}'; }
write() { jq -nc --arg f "$work/$1" --arg c "$2" '{file_path: $f, content: $c}'; }
edit() { jq -nc --arg f "$work/$1" --arg o "$2" --arg n "$3" '{file_path: $f, old_string: $o, new_string: $n}'; }

# Install commands that add telemetry.
check 2 Bash "$(sh 'npm i @sentry/node')"
check 2 Bash "$(sh 'cd web && npm install -D @vercel/analytics@latest')"
check 2 Bash "$(sh 'pnpm add posthog-js')"
check 2 Bash "$(sh 'yarn add mixpanel-browser')"
check 2 Bash "$(sh 'cargo add sentry --features tracing')"
check 2 Bash "$(sh 'pip install "opentelemetry-exporter-otlp==1.2"')"
check 2 Bash "$(sh 'python -m pip install sentry-sdk[flask]')"
check 0 Bash "$(sh 'npm i lodash')"
check 0 Bash "$(sh 'cargo add serde')"
# The shell route past the manifest edit.
check 2 Bash "$(sh "echo 'bugsnag==4' >> requirements-dev.txt")"

# Manifest edits that add telemetry.
check 2 Write "$(write package.json '{"dependencies": {"@sentry/react": "^8"}}')"
check 0 Write "$(write package.json '{"dependencies": {"lodash": "^4"}}')"
check 2 Edit "$(edit Cargo.toml $'[dependencies]\n' $'[dependencies]\nsentry = "0.32"\n')"
check 2 Edit "$(edit Podfile "pod 'Alamofire'" $'pod \'Alamofire\'\npod \'FirebaseCrashlytics\'')"
check 2 Edit "$(edit Package.swift '' '.package(url: "https://github.com/getsentry/sentry-cocoa", from: "8.0.0"),')"
check 2 Edit "$(edit pyproject.toml 'dependencies = []' 'dependencies = ["posthog>=3"]')"
check 2 Edit "$(jq -nc --arg f "$work/package.json" '{file_path: $f, edits: [{old_string: "a", new_string: "a"}, {old_string: "{", new_string: "{\"@datadog/browser-rum\": \"5\","}]}')"
# Removing telemetry, or bumping a dependency the manifest already has, passes.
printf '{"dependencies": {"@sentry/node": "^7"}}\n' >"$work/package.json"
check 0 Edit "$(edit package.json '"@sentry/node": "^7"' '"@sentry/node": "^8"')"
check 0 Edit "$(edit package.json '"@sentry/node": "^7"' '')"
# Not a manifest.
check 0 Edit "$(edit README.md '' 'We do not use Sentry.')"

# Read-only tools pass; a tool the gate does not know is refused.
check 0 Read "$(jq -nc --arg f "$work/package.json" '{file_path: $f}')"
check 2 WebFetch '{"url": "https://example.com"}'

echo "no-telemetry: $((n - fails))/$n passed"
[ "$fails" = 0 ]
