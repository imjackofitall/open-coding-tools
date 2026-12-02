#!/usr/bin/env bash
# Run the kitchen's suites, or run a ref's own test.sh with --at <ref>.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
root=$(pwd -P)
native=${JSTACK_NATIVE_DIR:-"$root/.scratch/jstack-bin"}
if [[ -z ${JSTACK_NATIVE_DIR:-} && ! -e $native/go-core && -f $root/.git ]]; then
  common=$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)
  native=${common%/*}/.scratch/jstack-bin
fi
if [[ $native != /* ]]; then
  echo 'JSTACK_NATIVE_DIR must be an absolute path' >&2
  exit 2
fi
if [[ ! -f $native/go-core || ! -x $native/go-core ]]; then
  printf 'Missing executable %s/go-core; run bash jstack/harness/go/install.sh [KITCHEN_ROOT] from the source checkout with pinned GO.\n' "$native" >&2
  exit 127
fi
exec "$native/go-core" test "$@"
