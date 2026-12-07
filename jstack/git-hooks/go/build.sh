#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 || -z $1 ]]; then
  echo 'usage: [GO=/path/to/go] bash build.sh OUTPUT' >&2
  exit 2
fi
out=$1
[[ $out = /* ]] || out=$PWD/$out
pin=go1.27.4
if [[ -n ${COOK_ORCH:-} ]]; then
  default_go=${COOK_ORCH%/orchestration}/toolchains/$pin/bin/go
else
  default_go=go
fi
go=$(command -v "${GO:-$default_go}")
[[ $go = /* ]] || go=$PWD/$go
src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
work=$(mktemp -d "${TMPDIR:-/tmp}/git-gate-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/cache" "$work/tmp"
runner=(env -i PATH=/usr/bin:/bin TMPDIR="$work/tmp" GOCACHE="$work/cache"
  GOTOOLCHAIN=local GOENV=off GO111MODULE=off GOPROXY=off GOSUMDB=off CGO_ENABLED=0 "$go")
version=$("${runner[@]}" version)
if [[ $version != "go version $pin "* ]]; then
  printf 'need %s, got %s\n' "$pin" "$version" >&2
  exit 1
fi
cd "$src"
# Match the Invariants recipe: -trimpath alone leaves path-dependent linker build IDs.
"${runner[@]}" build -trimpath -buildvcs=false -ldflags=-buildid= -o "$out" cards.go config.go destination_client.go main.go managed.go policy.go
