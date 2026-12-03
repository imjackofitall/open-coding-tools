#!/usr/bin/env bash
set -euo pipefail

case ${1:-all} in
  all) tools=(docs-site quotes) ;;
  site) tools=(docs-site) ;;
  quotes) tools=(quotes) ;;
  *) echo 'usage: bun run build:native [site|quotes|all]' >&2; exit 2 ;;
esac
if [[ $# -gt 1 ]]; then echo 'usage: bun run build:native [site|quotes|all]' >&2; exit 2; fi
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
out=$root/.scratch/native
mkdir -p "$out"
stage=$(mktemp -d "$out/docs.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
builder=$root/jstack/harness/go/build.sh
for tool in "${tools[@]}"; do
  bash "$builder" "$root/docs/scripts/go-${tool#docs-}" "$stage/$tool" main.go
done
for tool in "${tools[@]}"; do mv -- "$stage/$tool" "$out/"; done
