#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../.." && pwd -P)
cd "$root"
: "${GO:?set GO to the official Go 1.27.4 executable}"
export GO
bun=${BUN:-$(command -v bun || npm exec --offline --yes --package=bun@1.4.5 -- sh -c 'command -v bun')}
if [[ $("$bun" --version) != 1.4.5 ]]; then
  echo 'set BUN to the Bun 1.4.5 executable' >&2
  exit 2
fi
export PATH="$(dirname -- "$bun"):$PATH"
work=$(mktemp -d "${TMPDIR:-/tmp}/go-kitchen-verify.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export JSTACK_BUN_BASELINE="$work/reference"
mkdir "$JSTACK_BUN_BASELINE"
git archive 9c28a34708de5d571a8d2faef5c5293c258e7c5b | tar -xf - -C "$JSTACK_BUN_BASELINE"
ln -s "$root/node_modules" "$JSTACK_BUN_BASELINE/node_modules"
ln -s "$root/jstack/dashboard/node_modules" "$JSTACK_BUN_BASELINE/jstack/dashboard/node_modules"
mkdir "$work/build one" "$work/build-two" "$work/other home"

printf 'Host: %s\n' "$(uname -sm)"
TIMEFORMAT='First clean kitchen build: %3R s wall'
time TMPDIR="$work/build one" bash jstack/cli/go/build.sh "$work/kitchen-first"
TIMEFORMAT='Second clean kitchen build: %3R s wall'
time env TMPDIR="$work/build-two" HOME="$work/other home" LC_ALL=C TZ=Pacific/Auckland EDITOR=emacs \
  GOFLAGS=-bad-flag GOOS=plan9 GOARCH=386 GOEXPERIMENT=bad-experiment GOTOOLCHAIN=invalid \
  GOROOT=/missing GOWORK=/missing GOENV=/missing GOCACHE=/missing CGO_ENABLED=1 \
  bash jstack/cli/go/build.sh "$work/kitchen-second"
first=$(shasum -a 256 "$work/kitchen-first" | cut -d ' ' -f 1)
second=$(shasum -a 256 "$work/kitchen-second" | cut -d ' ' -f 1)
[[ $first == "$second" ]]
cmp "$work/kitchen-first" "$work/kitchen-second"
printf 'Byte-identical kitchen executable SHA-256: %s\n' "$first"

bash jstack/invariants/go/build.sh "$work/invariants"
"$bun" --no-install --no-env-file "$JSTACK_BUN_BASELINE/jstack/harness/fixtures/core-commands/replay.ts"
"$bun" --no-install --no-env-file jstack/harness/fixtures/go-kitchen/replay.ts parity \
  "$work/kitchen-first" "$work/invariants" "$work/kitchen-second"
