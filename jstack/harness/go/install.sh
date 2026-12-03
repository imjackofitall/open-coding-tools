#!/usr/bin/env bash
set -euo pipefail

if [[ $# -gt 1 || ${1-default} == '' ]]; then
  echo 'usage: GO=/path/to/go1.27.4/bin/go bash jstack/harness/go/install.sh [KITCHEN_ROOT]' >&2
  exit 2
fi
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd -P)
kitchen=$root
if [[ $# == 1 ]]; then kitchen=$(cd -- "$1" && pwd -P); fi

mkdir -p "$root/.scratch"
work=$(mktemp -d "$root/.scratch/jstack-install.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT

build() {
  local out=$1 src=$root/jstack/$2/go
  (
    export LC_ALL=C
    cd "$src"
    bash "$root/jstack/harness/go/build.sh" "$src" "$work/$out" ./*.go
  )
}

build jstack cli
build go-core executive-chef
build invariants invariants
build git-gate git-hooks
build tool-hooks hooks

publish() (
  local bin=$1/.scratch/jstack-bin tool stage
  mkdir -p "$bin"
  stage=$(mktemp -d "$bin/.install.XXXXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  for tool in jstack go-core invariants git-gate tool-hooks; do
    install -m 0755 "$work/$tool" "$stage/$tool"
  done
  for tool in jstack go-core invariants git-gate tool-hooks; do
    mv -f "$stage/$tool" "$bin/$tool"
  done
  printf 'Installed native tools: %s\n' "$bin"
)

publish "$root"
if [[ $kitchen != "$root" ]]; then publish "$kitchen"; fi
