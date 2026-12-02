#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../.." && pwd -P)
mode=${1:-all}
if [[ $# -gt 1 || ( $mode != all && $mode != --reference && $mode != --production ) ]]; then
  echo 'usage: verify.sh [--reference|--production]' >&2
  exit 2
fi
export LC_ALL=C NO_COLOR=1
unset NODETERM_NODE_ID JSTACK_INVARIANTS
bun=${BUN:-bun}
bun=$(command -v "$bun")
if [[ $("$bun" --version) != 1.4.5 ]]; then
  echo 'set BUN to the Bun 1.4.5 executable' >&2
  exit 1
fi
native=${JSTACK_NATIVE_DIR:-"$root/.scratch/jstack-bin"}
fixture="$root/jstack/harness/fixtures/go-core-gate"
work=$(mktemp -d "${TMPDIR:-/tmp}/go-core-verify.XXXXXXXX")
work=$(cd "$work" && pwd -P)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/bin"
ln -s "$bun" "$work/bin/bun"
export JSTACK_BUN="$bun" PATH="$work/bin:$PATH"
printf 'Bun %s\n' "$("$bun" --revision)"

if [[ $mode != --production ]]; then
  : "${GO:?set GO to the pinned Go 1.27.4 executable}"
  ref="$work/reference"
  mkdir "$ref" "$work/first" "$work/second path" "$work/changed-home" "$work/changed-tmp"
  # The reviewed open-cook candidate and original Bun drivers run only in the historical replay.
  git -C "$root" archive 45b5c7a27b4d65dca75dedc819dd7d7c4f275186 | tar -xf - -C "$ref"
  for deps in node_modules jstack/dashboard/node_modules; do
    if [[ -d $root/$deps ]]; then ln -s "$root/$deps" "$ref/$deps"; fi
  done
  for dir in "$work/first" "$work/second path"; do
    cp "$ref"/jstack/executive-chef/go/{build.sh,*.go} "$dir/"
  done

  printf 'Host: %s; %s\n' "$(uname -sm)" "$(env -i PATH=/usr/bin:/bin GOTOOLCHAIN=local "$GO" version)"
  TIMEFORMAT='First clean build: %3R s wall'
  time bash "$work/first/build.sh" "$work/first/go-core"
  TIMEFORMAT='Second clean build: %3R s wall'
  time env HOME="$work/changed-home" TMPDIR="$work/changed-tmp" LC_ALL=C TZ=Pacific/Auckland \
    GOFLAGS=-bad-flag GOOS=plan9 GOARCH=386 GOEXPERIMENT=bad-experiment GOTOOLCHAIN=invalid \
    GOROOT=/missing GOWORK=/missing GOENV=/missing GOCACHE=/missing CGO_ENABLED=1 \
    bash "$work/second path/build.sh" "$work/second path/go-core"
  sha_first=$(shasum -a 256 "$work/first/go-core")
  cmp "$work/first/go-core" "$work/second path/go-core"
  printf 'Byte-identical reference Go Core binaries: %s SHA-256\n' "${sha_first%% *}"

  bash "$ref/jstack/invariants/go/build.sh" "$work/first/invariants"
  export GO_CORE="$work/first/go-core" JSTACK_ROOT="$ref"
  replay=("$bun" --no-install --no-env-file "$ref/jstack/harness/fixtures/core-gate/replay.ts")
  "${replay[@]}" "$ref/jstack/test.sh" | tee "$work/bun-gate.log"
  "${replay[@]}" "$fixture/go-gate.sh" | tee "$work/go-gate.log"
  for runtime in bun go; do
    sed -E 's/^(green|runtime|type): (exit [0-9]+), [0-9.]+ ms$/\1: \2/' "$work/$runtime-gate.log" >"$work/$runtime-gate.normal"
  done
  diff -u "$work/bun-gate.normal" "$work/go-gate.normal"
  "$bun" --no-install --no-env-file "$fixture/replay.ts"
fi

if [[ $mode != --reference ]]; then
  if [[ $native != /* || ! -x $native/go-core || ! -x $native/invariants ]]; then
    echo 'Install native tools with bash jstack/harness/go/install.sh [KITCHEN_ROOT] from the source checkout with pinned GO.' >&2
    exit 127
  fi
  unset JSTACK_ROOT
  export JSTACK_NATIVE_DIR="$native"
  "$bun" --no-install --no-env-file "$fixture/replay.ts" --production
fi
