#!/usr/bin/env bash
set -euo pipefail
: "${GO:?set GO to the exact Go 1.27.4 executable}"
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../.." && pwd -P)
work=$(mktemp -d "${TMPDIR:-/tmp}/go-docs-site.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/first" "$work/second path" "$work/changed-home"
for dir in "$work/first" "$work/second path"; do
  cp "$root"/docs/scripts/go-site/{build.sh,main.go} "$dir/"
done

printf 'Host: %s\n' "$(uname -sm)"
TIMEFORMAT='First clean Go compile: %3R s wall'
time bash "$work/first/build.sh" "$work/first/docs-site"
TIMEFORMAT='Second clean Go compile: %3R s wall'
time env HOME="$work/changed-home" LC_ALL=C TZ=Pacific/Auckland \
  GOFLAGS=-bad-flag GOOS=plan9 GOARCH=386 GOEXPERIMENT=bad-experiment GOTOOLCHAIN=invalid \
  GOROOT=/missing GOWORK=/missing GOENV=/missing GOCACHE=/missing CGO_ENABLED=1 \
  bash "$work/second path/build.sh" "$work/second path/docs-site"
first=$(shasum -a 256 < "$work/first/docs-site")
second=$(shasum -a 256 < "$work/second path/docs-site")
[[ $first == "$second" ]]
printf 'Identical binaries: %s SHA-256\n' "${first%% *}"

bun=${BUN:-$(command -v bun || npm exec --offline --yes --package=bun@1.4.5 -- sh -c 'command -v bun')}
if [[ $("$bun" --version) != 1.4.5 ]]; then
  echo 'set BUN to the Bun 1.4.5 executable' >&2
  exit 1
fi
cd "$root"
"$bun" --no-install --no-env-file jstack/harness/fixtures/docs-build/replay.ts "$work/cases" "$work/first/docs-site"
"$bun" --no-install --no-env-file jstack/harness/fixtures/go-docs-site/replay.ts "$work" "$work/first/docs-site"
