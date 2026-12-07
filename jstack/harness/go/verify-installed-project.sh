#!/usr/bin/env bash
# Build a stage and prove the installed-only private profile without touching the login installation.
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd -P)
cd "$root"
go=$(command -v "${GO:-go}")
bun=$(command -v "${BUN:-bun}")
[[ $go = /* && $bun = /* && $# -le 1 ]] || { echo 'Use absolute paths for Go 1.27.4 and Bun 1.4.5.' >&2; exit 2; }
export GO111MODULE=off GOTOOLCHAIN=local GOENV=off GOPROXY=off GOSUMDB=off CGO_ENABLED=0
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
[[ $("$go" version) == 'go version go1.27.4 '* ]] || { echo 'Use Go 1.27.4.' >&2; exit 2; }
work=$(mktemp -d "${TMPDIR:-/tmp}/jstack-installed-project.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
native=${1:-$work/jstack}
if [[ $# == 0 ]]; then "$go" build -trimpath -buildvcs=false -o "$native" ./jstack/cli/go; fi
bash jstack/harness/go/stage-installed-project.sh "$native" "$bun" "$work/stage"
if "$work/stage/bin/jstack" __project-display "$(printf '%064d' 0)" alpha 0; then
  echo 'An uninstalled profile opened a listener.' >&2
  exit 1
else
  status=$?
  [[ $status == 3 ]]
fi
"$go" test -c -o "$work/stage/bin/fixture-jstack" ./jstack/cli/go
"$go" test -c -o "$work/stage/bin/fixture-gate" ./jstack/git-hooks/go
"$work/stage/bin/fixture-jstack" -test.run '^(TestProjectReadRequiresInstalledLauncher|TestInitGrant)$'
JSTACK_PROJECT_FIXTURES="$work/stage/bin" "$bun" --no-install --no-env-file test --timeout 25000 jstack/harness/fixtures/installed-project/read.test.ts
