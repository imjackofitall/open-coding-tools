#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 || $1 != /* || $2 != /* || ! -x $1 || ! -x $2 || -e $3 || -L $3 ]]; then
  echo 'usage: bash stage-installed-project.sh /path/to/jstack /path/to/bun NEW_STAGING_DIR' >&2
  exit 2
fi
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd -P)
out=$(cd -- "$(dirname -- "$3")" && pwd -P)/$(basename -- "$3")
stage=$(mktemp -d "${out%/*}/.installed-project.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
mkdir "$stage/bin"
/usr/bin/install -m 0755 "$1" "$stage/bin/jstack"
/usr/bin/install -m 0755 "$2" "$stage/bin/bun"
runner=(env -i PATH=/usr/bin:/bin LC_ALL=C HOME="$stage" "$stage/bin/bun" --no-install --no-env-file)
if [[ $("${runner[@]}" --version) != 1.4.5 ]]; then
  echo 'Use the pinned Bun 1.4.5 executable.' >&2
  exit 2
fi
cd "$root"
"${runner[@]}" build jstack/cli/project-read.ts --target=bun --outfile "$stage/bin/jstack-project-read.js"
chmod 0644 "$stage/bin/jstack-project-read.js"
mv -- "$stage" "$out"
printf 'Staged the private read profile at %s (not installed or started).\n' "$out"
