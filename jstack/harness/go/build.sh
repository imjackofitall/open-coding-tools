#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 3 || -z $2 ]]; then
  echo 'usage: [GO=/path/to/go] bash build.sh SOURCE-DIR OUTPUT MAIN.go [FILE.go ...]' >&2
  exit 2
fi
src=$1 out=$2
shift 2
[[ $out = /* ]] || out=$PWD/$out

pin=go1.27.4
default_go=go
if [[ -n ${COOK_ORCH:-} ]]; then
  default_go=${COOK_ORCH%/orchestration}/toolchains/$pin/bin/go
fi
go=$(command -v "${GO:-$default_go}") || { printf 'Go not found: %s\n' "${GO:-$default_go}" >&2; exit 1; }
[[ $go = /* ]] || go=$PWD/$go

scratch=$(mktemp -d "${TMPDIR:-/tmp}/jstack-go-build.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/cache" "$scratch/tmp"
runner=(env -i PATH=/usr/bin:/bin TMPDIR="$scratch/tmp" GOCACHE="$scratch/cache"
  GOTOOLCHAIN=local GOENV=off GO111MODULE=off GOPROXY=off GOSUMDB=off CGO_ENABLED=0 "$go")
version=$("${runner[@]}" version)
if [[ $version != "go version $pin "* ]]; then
  printf 'need %s, got %s\n' "$pin" "$version" >&2
  exit 1
fi

cd -- "$src"
# Explicit filenames give the main package a path-independent identity. The default linker ID does not.
"${runner[@]}" build -trimpath -buildvcs=false -ldflags=-buildid= -o "$out" "$@"
