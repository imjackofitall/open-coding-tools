#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../.." && pwd -P)
src=$root/jstack/git-hooks/go
work=$(mktemp -d "${TMPDIR:-/tmp}/git-gate-verify.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
if (($# > 1)); then
  echo 'usage: verify.sh [ABSOLUTE_NATIVE_BIN_DIR]' >&2
  exit 2
fi
native=${1:-"$work/native"}
[[ $native = /* ]] || { echo 'use an absolute native bin dir' >&2; exit 2; }
if (($# == 0)); then
  : "${GO:?set GO to the pinned Go 1.27.4 executable}"
  export GO
  mkdir "$native"
  mkdir "$work/first" "$work/second path" "$work/changed-home"
  for dir in "$work/first" "$work/second path"; do
    cp "$src"/build.sh "$src"/*.go "$dir/"
  done

  printf 'Host: %s\n' "$(uname -sm)"
  TIMEFORMAT='First clean gate build: %3R s wall'
  time bash "$work/first/build.sh" "$work/first/gate"
  TIMEFORMAT='Second clean gate build: %3R s wall'
  time env HOME="$work/changed-home" LC_ALL=C TZ=Pacific/Auckland \
    GOFLAGS=-bad-flag GOOS=plan9 GOARCH=386 GOEXPERIMENT=bad-experiment GOTOOLCHAIN=invalid \
    GOROOT=/missing GOWORK=/missing GOENV=/missing GOCACHE=/missing CGO_ENABLED=1 \
    bash "$work/second path/build.sh" "$work/second path/gate"
  cmp "$work/first/gate" "$work/second path/gate"
  printf 'Byte-identical gate binaries: %s SHA-256\n' "$(shasum -a 256 "$work/first/gate" | cut -d ' ' -f 1)"
  cp "$work/first/gate" "$native/git-gate"
  bash "$root/jstack/invariants/go/build.sh" "$native/invariants"
  bash "$root/jstack/cli/go/build.sh" "$native/jstack"
fi

if [[ -z ${JSTACK_BUN_BASELINE:-} ]]; then
  JSTACK_BUN_BASELINE=$work/reference
  mkdir "$JSTACK_BUN_BASELINE"
  git -C "$root" archive 9c28a347 jstack | tar -xf - -C "$JSTACK_BUN_BASELINE"
fi
export JSTACK_BUN_BASELINE
bun=${BUN:-$(command -v bun)}
if [[ $("$bun" --version) != 1.4.5 ]]; then
  echo 'set BUN to the Bun 1.4.5 executable' >&2
  exit 1
fi
"$bun" run --config=/dev/null --no-install --no-env-file "$(dirname -- "${BASH_SOURCE[0]}")/replay.ts" \
  "$work" "$native"
