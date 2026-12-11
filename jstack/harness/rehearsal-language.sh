#!/bin/sh
set -eu

source_for() {
  case "$1" in
    swift) printf '%s\n' docs/rehearsal/swift/main.swift ;;
    rust) printf '%s\n' docs/rehearsal/rust/main.rs ;;
    typescript) printf '%s\n' docs/rehearsal/typescript/main.ts ;;
    *) printf 'Unknown rehearsal language: %s\n' "$1" >&2; return 2 ;;
  esac
}

check() {
  language=$1
  source=$(source_for "$language")
  if [ ! -f "$source" ]; then
    printf 'Missing %s\n' "$source" >&2
    return 1
  fi
  case "$language" in
    swift)
      /usr/bin/swiftc "$source" -o "$scratch/main"
      "$scratch/main" >"$scratch/actual"
      ;;
    rust)
      rustc --edition=2021 "$source" -o "$scratch/main"
      "$scratch/main" >"$scratch/actual"
      ;;
    typescript) bun --no-env-file --no-install "$source" >"$scratch/actual" ;;
  esac
  printf 'rehearsal %s\n' "$language" >"$scratch/expected"
  if ! cmp -s "$scratch/expected" "$scratch/actual"; then
    printf '%s: expected the single line "rehearsal %s", observed:\n' "$source" "$language" >&2
    cat "$scratch/actual" >&2
    return 1
  fi
  printf '%s: passed\n' "$language"
}

if [ "$#" -ne 1 ]; then
  printf 'usage: rehearsal-language.sh swift|rust|typescript|present\n' >&2
  exit 2
fi
scratch=$(mktemp -d "${TMPDIR:-/tmp}/rehearsal-language.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
if [ "$1" != present ]; then
  check "$1"
  exit
fi
found=false
for language in swift rust typescript; do
  if [ -f "$(source_for "$language")" ]; then
    found=true
    check "$language"
  fi
done
if [ "$found" = false ]; then
  printf 'No rehearsal program is present in this candidate.\n' >&2
  exit 1
fi
