#!/usr/bin/env bash
set -euo pipefail
: "${GO:?Set GO to the exact Go 1.27.4 executable}"
export GO
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../.." && pwd -P)
work=$(mktemp -d "${TMPDIR:-/tmp}/dashboard-measure-verify.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/changed-home" "$work/changed-tmp"
for dir in "$work/one" "$work/second path"; do
  mkdir -p "$dir/baseline/go" "$dir/scripts/go"
  cp "$root"/jstack/dashboard/baseline/go/{build.sh,*.go} "$dir/baseline/go/"
  cp "$root"/jstack/dashboard/scripts/go/*.go "$dir/scripts/go/"
done

first=$work/one/dashboard-measure
second="$work/second path/dashboard measure"
printf 'Host: %s\n' "$(uname -sm)"
TIMEFORMAT='First clean build: %3R s wall'
time bash "$work/one/baseline/go/build.sh" "$first"
TIMEFORMAT='Second clean build: %3R s wall'
time env HOME="$work/changed-home" TMPDIR="$work/changed-tmp" LC_ALL=C TZ=Pacific/Auckland \
  GOFLAGS=-bad-flag GOOS=plan9 GOARCH=386 GOEXPERIMENT=bad-experiment GOTOOLCHAIN=invalid \
  GOROOT=/missing GOWORK=/missing GOENV=/missing GOCACHE=/missing GOPATH=/missing CGO_ENABLED=1 \
  bash "$work/second path/baseline/go/build.sh" "$second"
first_sha=$(shasum -a 256 "$first" | cut -d ' ' -f 1)
second_sha=$(shasum -a 256 "$second" | cut -d ' ' -f 1)
if [[ $first_sha != "$second_sha" ]]; then
  printf 'Different SHA-256: %s vs %s\n' "$first_sha" "$second_sha" >&2
  exit 1
fi
cmp "$first" "$second"
printf 'Byte-identical binaries: %s SHA-256\n' "$first_sha"

bun=${BUN:-$(command -v bun || npm exec --offline --yes --package=bun@1.4.5 -- sh -c 'command -v bun')}
if [[ $("$bun" --version) != 1.4.5 ]]; then
  echo 'set BUN to the Bun 1.4.5 executable' >&2
  exit 1
fi
printf 'Bun: %s\n' "$("$bun" --revision)"
runner=()
if [[ $(uname -s) = Darwin && -x /usr/bin/sandbox-exec ]]; then
  runner=(/usr/bin/sandbox-exec -p '(version 1) (allow default) (deny network*)')
fi
"${runner[@]}" "$bun" --no-env-file --no-install "$root/jstack/harness/fixtures/go-dashboard-measure/replay.ts" "$first" "$work"
