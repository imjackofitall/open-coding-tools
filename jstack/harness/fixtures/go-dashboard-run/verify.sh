#!/usr/bin/env bash
set -euo pipefail
: "${GO:?set GO to the exact Go 1.27.4 executable}"
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
bun=${BUN:-$(command -v bun || npm exec --offline --yes --package=bun@1.4.5 -- sh -c 'command -v bun')}
[[ $("$bun" --version) == 1.4.5 ]] || { echo 'set BUN to the Bun 1.4.5 executable' >&2; exit 1; }
work=$(mktemp -d "${TMPDIR:-/tmp}/dash-launcher-verify.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
first=$work/first
second=$work/second\ path
mkdir "$first" "$second" "$work/home" "$work/tmp"
for src in "$first" "$second"; do
  cp "$here"/candidate/{build.sh,main.go} "$src/"
done
TIMEFORMAT='First clean Go build: %3R s wall'
time bash "$first/build.sh" "$first/dash-launcher"
TIMEFORMAT='Second clean Go build: %3R s wall'
time env HOME="$work/home" TMPDIR="$work/tmp" LC_ALL=C TZ=Pacific/Auckland \
  GOFLAGS=-bad-flag GOOS=plan9 GOARCH=386 GOEXPERIMENT=bad-experiment GOTOOLCHAIN=invalid \
  GOROOT=/missing GOWORK=/missing GOENV=/missing GOCACHE=/missing CGO_ENABLED=1 \
  bash "$second/build.sh" "$second/dash-launcher"
first_sha=$(shasum -a 256 < "$first/dash-launcher")
second_sha=$(shasum -a 256 < "$second/dash-launcher")
[[ $first_sha == "$second_sha" ]]
cmp "$first/dash-launcher" "$second/dash-launcher"
printf 'Byte-identical Go launcher SHA-256: %s\n' "${first_sha%% *}"
"$bun" --no-install --no-env-file "$here/replay.ts" "$first/dash-launcher"
