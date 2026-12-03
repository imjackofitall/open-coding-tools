#!/usr/bin/env bash
set -euo pipefail
: "${GO:?set GO to the exact Go 1.27.4 executable}"
[[ $GO = /* && -x $GO ]]
export GO
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../.." && pwd -P)
fixture=$root/jstack/harness/fixtures/go-prep
work=$(mktemp -d "${TMPDIR:-/tmp}/prep-verify.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/first" "$work/second path" "$work/changed-home" "$work/changed-tmp"
for dir in "$work/first" "$work/second path"; do
  cp "$fixture"/candidate/{build.sh,*.go} "$dir/"
done
TIMEFORMAT='First clean build: %3R s wall'
time bash "$work/first/build.sh" "$work/first/prep"
TIMEFORMAT='Second clean build: %3R s wall'
time (cd "$work/second path"; env HOME="$work/changed-home" TMPDIR="$work/changed-tmp" LC_ALL=C TZ=Pacific/Auckland \
  GOFLAGS=-bad-flag GOOS=plan9 GOARCH=386 GOEXPERIMENT=bad-experiment GOTOOLCHAIN=invalid \
  GOROOT=/missing GOWORK=/missing GOENV=/missing GOCACHE=/missing CGO_ENABLED=1 \
  bash build.sh ./prep)
a=$(shasum -a 256 < "$work/first/prep")
b=$(shasum -a 256 < "$work/second path/prep")
[[ $a == "$b" ]]
cmp "$work/first/prep" "$work/second path/prep"
printf 'Byte-identical binaries: %s SHA-256\n' "${a%% *}"

core=$work/first/prep
if [[ $(uname -s) == Darwin ]]; then
  cp "$fixture/platform.go" "$work/first/platform.go"
  bash "$work/first/build.sh" "$work/first/prep-core"
  core=$work/first/prep-core
fi
bun=${BUN:-bun}
if [[ $("$bun" --version) != 1.4.5 ]]; then
  echo 'set BUN to the Bun 1.4.5 executable' >&2
  exit 1
fi
# Compare the unselected candidate against the archived Bun plate, not against the later native install.
reference=$work/reference
mkdir "$reference"
git -C "$root" archive fd631861937ceb6830101909501a23f30d17a434 | tar -xf - -C "$reference"
# The replay runs dash init, not its Node-only config loader. Defer that loader's import.
"$bun" --no-install --no-env-file -e '
  import fs from "node:fs";
  const file = process.argv[1];
  fs.writeFileSync(file, fs.readFileSync(file, "utf8")
    .replace("createRequire, registerHooks", "createRequire")
    .replace("  registerHooks({", "  const { registerHooks } = await import(\"node:module\");\n  registerHooks({"));
' "$reference/jstack/dashboard/bin/dash"
ln -s "$root/node_modules" "$reference/node_modules"
target=$reference/jstack/harness/fixtures/go-prep
mkdir "$target"
cp "$fixture/replay.ts" "$target/"
git -C "$reference" init -q
BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 "$bun" --no-install --no-env-file "$target/replay.ts" "$work" "$work/first/prep" "$core"
