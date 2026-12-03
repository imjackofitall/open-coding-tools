#!/usr/bin/env bash
set -euo pipefail

# Requirement: BUILD-1 Go kitchen source order does not depend on locale
# The builder MUST give Go the same ordered list of sources under every shell locale.
# Scenario: WHEN shell collation changes THEN initialisation order and executable bytes stay the same.
# Relied on: BUILD-1 build-order.test.sh
# Bash expands the Go source list before the clean compiler environment applies.
export LC_ALL=C

if [[ $# != 1 || -z $1 ]]; then
  echo 'usage: GO=/path/to/go1.27.4/bin/go bash build.sh OUTPUT' >&2
  exit 2
fi
out=$1
[[ $out = /* ]] || out=$PWD/$out
src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
cd "$src"
exec bash ../../harness/go/build.sh "$src" "$out" ./*.go
