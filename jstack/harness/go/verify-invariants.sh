#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd -P)
work=$(mktemp -d "${TMPDIR:-/tmp}/invariants-verify.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/first" "$work/second path" "$work/changed-home"
for dir in "$work/first" "$work/second path"; do
  cp "$root"/jstack/invariants/go/{build.sh,*.go} "$dir/"
done

printf 'Host: %s\n' "$(uname -sm)"
TIMEFORMAT='First clean build: %3R s wall'
time bash "$work/first/build.sh" "$work/first/invariants"
TIMEFORMAT='Second clean build: %3R s wall'
time env HOME="$work/changed-home" LC_ALL=C TZ=Pacific/Auckland \
  GOFLAGS=-bad-flag GOOS=plan9 GOARCH=386 GOEXPERIMENT=bad-experiment GOTOOLCHAIN=invalid \
  GOROOT=/missing GOWORK=/missing GOENV=/missing GOCACHE=/missing CGO_ENABLED=1 \
  bash "$work/second path/build.sh" "$work/second path/invariants"
cmp "$work/first/invariants" "$work/second path/invariants"
printf 'Byte-identical binaries: %s SHA-256\n' "$(shasum -a 256 "$work/first/invariants" | cut -d ' ' -f 1)"

bun=${BUN:-$(command -v bun)}
if [[ $("$bun" --version) != 1.4.5 ]]; then
  echo 'set BUN to the Bun 1.4.5 executable' >&2
  exit 1
fi
replay=("$bun" --no-install --no-env-file "$root/jstack/harness/go/replay.ts" "$work/first/invariants" "$(command -v git)")
"${replay[@]}" parity
"${replay[@]}" launch
