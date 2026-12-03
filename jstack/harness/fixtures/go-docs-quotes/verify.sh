#!/usr/bin/env bash
set -euo pipefail
: "${GO:?set GO to the exact Go 1.27.4 executable}"
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../.." && pwd -P)
work=$(mktemp -d "${TMPDIR:-/tmp}/go-docs-quotes.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/first" "$work/second path" "$work/changed-home"
for dir in "$work/first" "$work/second path"; do
  cp "$root"/docs/scripts/go-quotes/{build.sh,main.go} "$dir/"
done

printf 'Host: %s\n' "$(uname -sm)"
"$GO" version
TIMEFORMAT='First clean build: %3R s wall'
time bash "$work/first/build.sh" "$work/first/quotes"
TIMEFORMAT='Second clean build: %3R s wall'
time env HOME="$work/changed-home" LC_ALL=C TZ=Pacific/Auckland \
  GOFLAGS=-bad-flag GOOS=plan9 GOARCH=386 GOEXPERIMENT=bad-experiment GOTOOLCHAIN=invalid \
  GOROOT=/missing GOWORK=/missing GOENV=/missing GOCACHE=/missing CGO_ENABLED=1 \
  bash "$work/second path/build.sh" "$work/second path/quotes"
first=$(shasum -a 256 "$work/first/quotes")
second=$(shasum -a 256 "$work/second path/quotes")
if [[ ${first%% *} != "${second%% *}" ]]; then
  printf 'Build hashes differ:\n%s\n%s\n' "$first" "$second" >&2
  exit 1
fi
printf 'Identical SHA-256: %s\n' "${first%% *}"

bun=${BUN:-bun}
if [[ $("$bun" --version) != 1.4.5 ]]; then
  echo 'set BUN to the Bun 1.4.5 executable' >&2
  exit 1
fi
printf 'Bun: %s\n' "$("$bun" --revision)"
"$bun" --no-install --no-env-file "$root/jstack/harness/fixtures/go-docs-quotes/replay.ts" "$work/first/quotes" "$work"
