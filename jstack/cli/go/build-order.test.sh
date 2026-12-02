#!/usr/bin/env bash
set -euo pipefail

: "${GO:?set GO to the official Go 1.27.4 executable}"
work=$(mktemp -d "${TMPDIR:-/tmp}/go-kitchen-order.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
mkdir -p "$work/cli/go" "$work/harness/go"
cp "$here/build.sh" "$work/cli/go/"
cp "$here/../../harness/go/build.sh" "$work/harness/go/"
printf 'package main\nfunc main() {}\n' > "$work/cli/go/main.go"
printf 'package main\nfunc init() { println("copy") }\n' > "$work/cli/go/copy.go"
printf 'package main\nfunc init() { println("copy_hooks") }\n' > "$work/cli/go/copy_hooks.go"

mkdir "$work/first" "$work/second"
env LC_ALL=C TMPDIR="$work/first" bash "$work/cli/go/build.sh" "$work/first/kitchen"
env LC_ALL=en_US.UTF-8 TMPDIR="$work/second" bash "$work/cli/go/build.sh" "$work/second/kitchen"
cmp "$work/first/kitchen" "$work/second/kitchen"
[[ $("$work/second/kitchen" 2>&1) == $'copy\ncopy_hooks' ]]
printf 'BUILD-1: matching binaries and initialisation order under C and en_US.UTF-8\n'
