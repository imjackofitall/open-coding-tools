#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../.." && pwd -P)
work=$(mktemp -d "${TMPDIR:-/tmp}/tool-hooks-verify.XXXXXXXX")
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
    cp "$root"/jstack/hooks/go/{build.sh,*.go} "$dir/"
  done

  printf 'Host: %s\n' "$(uname -sm)"
  TIMEFORMAT='First clean build: %3R s wall'
  time bash "$work/first/build.sh" "$work/first/tool-hooks"
  TIMEFORMAT='Second clean build: %3R s wall'
  time env HOME="$work/changed-home" LC_ALL=C TZ=Pacific/Auckland \
    GOFLAGS=-bad-flag GOOS=plan9 GOARCH=386 GOEXPERIMENT=bad-experiment GOTOOLCHAIN=invalid \
    GOROOT=/missing GOWORK=/missing GOENV=/missing GOCACHE=/missing CGO_ENABLED=1 \
    bash "$work/second path/build.sh" "$work/second path/tool-hooks"
  cmp "$work/first/tool-hooks" "$work/second path/tool-hooks"
  printf 'Byte-identical tool hook binaries: %s SHA-256\n' "$(shasum -a 256 "$work/first/tool-hooks" | cut -d ' ' -f 1)"
  cp "$work/first/tool-hooks" "$native/tool-hooks"
  bash "$root/jstack/invariants/go/build.sh" "$native/invariants"
  bash "$root/jstack/cli/go/build.sh" "$native/jstack"
fi

if [[ -z ${JSTACK_BUN_BASELINE:-} ]]; then
  JSTACK_BUN_BASELINE=$work/reference
  mkdir "$JSTACK_BUN_BASELINE"
  git -C "$root" archive 9c28a347 jstack/hooks jstack/invariants jstack/orders | tar -xf - -C "$JSTACK_BUN_BASELINE"
fi
export JSTACK_BUN_BASELINE
BUN=${BUN:-$(command -v bun)}
if [[ $("$BUN" --version) != 1.4.5 ]]; then
  echo 'set BUN to the Bun 1.4.5 executable' >&2
  exit 1
fi
"$BUN" --no-install --no-env-file "$root/jstack/harness/fixtures/go-tool-hooks/replay.ts" "$root/jstack" "$native" "$work"
