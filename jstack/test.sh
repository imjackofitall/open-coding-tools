#!/usr/bin/env bash
# Run every jstack test suite: hooks/test/*.test.sh, node --test over each folder's *.test.ts (cli, trail, orders,
# invariants, formal, and any folder added later) and over .omp/tests when the kitchen has one (the omp extensions'
# tests, kept out of .omp/extensions because omp loads every .ts there as an extension; a public clone has none),
# tsc over the .ts files node runs as they are, and jstack's own invariants check. The display's own tests run with
# vitest from jstack/dashboard, so they are not here.
# The e2e folder's e2e/loop.test.ts runs the whole loop, card to Done, on a throwaway kitchen in about half a minute.
# One line per suite. A failing suite's full output goes to .scratch/test/jstack/<suite>.log.
# Exit 0 only when every suite passes. --at <ref> runs them on a clean copy of that commit instead of this tree.
set -uo pipefail
cd "$(dirname "$0")/.."

# Untracked fixtures, other cooks' half-done edits and other runs in this tree must not decide a result. So
# --at makes a detached worktree of <ref>, links this checkout's node_modules in (no install), runs that
# commit's own test.sh there, and removes the worktree however the run ends. A failing run's logs are kept.
# The worktree goes under a folder ending .noindex, which Spotlight never indexes: a whole tree per run is churn.
if [ "${1-}" = --at ]; then
  [ -n "${2-}" ] || { echo "usage: jstack/test.sh [--at <ref>]" >&2; exit 2; }
  sha=$(git rev-parse --verify --quiet "$2^{commit}") || { echo "--at: $2 is not a commit here" >&2; exit 2; }
  wt=.scratch/at.noindex/$sha-$$
  mkdir -p .scratch/at.noindex
  git worktree add --quiet --detach "$wt" "$sha" || exit 2
  trap 'git worktree remove --force "$wt"' EXIT
  trap 'exit 130' INT TERM HUP
  for nm in node_modules jstack/dashboard/node_modules; do
    [ -d "$nm" ] && [ -d "$(dirname "$wt/$nm")" ] && ln -s "$PWD/$nm" "$wt/$nm"
  done
  bash "$wt/jstack/test.sh"
  code=$?
  if [ "$code" -ne 0 ] && [ -d "$wt/.scratch/test/jstack" ]; then
    rm -rf ".scratch/test/at/$sha" && mkdir -p .scratch/test/at && cp -R "$wt/.scratch/test/jstack" ".scratch/test/at/$sha"
    echo "failing logs kept in .scratch/test/at/$sha"
  fi
  exit "$code"
fi

logs=.scratch/test/jstack
mkdir -p "$logs"

# Two runs at once share these logs and each suite's fixtures under .scratch/test, and fail each other. So one
# run at a time: a second waits for the first, and takes over a lock whose run has gone.
lock=.scratch/test/jstack.lock
until mkdir "$lock" 2>/dev/null; do
  pid=$(cat "$lock/pid" 2>/dev/null)
  if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then rm -rf "$lock"; continue; fi
  sleep 1
done
echo $$ >"$lock/pid"
trap 'rm -rf "$lock"' EXIT
failed=0

# report <name> <exit code> <log>: one line for the suite.
report() {
  local name=$1 code=$2 log=$3 last
  last=$(grep -v '^[[:space:]]*$' "$log" | tail -n 1)
  if [ "$code" -eq 0 ]; then
    echo "PASS $name: $last"
    rm -f "$log"
  else
    echo "FAIL $name (exit $code): $last [log: $log]"
    failed=$((failed + 1))
  fi
}

for t in jstack/hooks/test/*.test.sh; do
  [ -e "$t" ] || continue
  name=${t#jstack/}
  log="$logs/$(printf '%s' "$name" | tr '/' '_').log"
  bash "$t" >"$log" 2>&1
  report "$name" $? "$log"
done

for dir in jstack/*/ .omp/tests; do
  dir=${dir%/}
  [ "$dir" = jstack/dashboard ] || [ ! -d "$dir" ] && continue
  tests=()
  while IFS= read -r f; do tests+=("$f"); done < <(find "$dir" -name node_modules -prune -o -name '*.test.ts' -print | sort)
  [ "${#tests[@]}" -gt 0 ] || continue
  name="${dir#jstack/}/*.test.ts"
  log="$logs/$(printf '%s' "${dir#jstack/}" | tr '/' '_').log"
  # The summary's last line is the duration; the pass and fail counts read better.
  node --test --test-reporter=spec "${tests[@]}" >"$log" 2>&1
  code=$?
  printf '%s\n' "$(grep -E '^ℹ (pass|fail) ' "$log" | tr '\n' ' ')" >>"$log"
  report "$name" "$code" "$log"
done

# Node runs these .ts files by stripping their types, and it refuses enums, namespaces and parameter properties.
# tsc --erasableSyntaxOnly finds those (and type errors) before node does, in these files and the card library
# files they import. It's the display's TypeScript, so there's nothing extra to install.
log="$logs/tsc.log"
files=()
while IFS= read -r f; do files+=("$f"); done < <(find jstack -name node_modules -prune -o -path jstack/dashboard -prune -o -name '*.ts' -print | sort)
if ts=$(node -p 'require.resolve("typescript/package.json", { paths: ["jstack/dashboard"] })' 2>"$log"); then
  node "$(dirname "$ts")/bin/tsc" --noEmit --erasableSyntaxOnly --allowImportingTsExtensions --module nodenext \
    --target esnext --types node "${files[@]}" >"$log" 2>&1
  code=$?
  [ "$code" -eq 0 ] && echo "${#files[@]} files, nothing node's type stripping refuses" >>"$log"
else
  echo "no TypeScript for jstack/dashboard: run npm install at the repo root" >>"$log"
  code=2
fi
report "tsc --erasableSyntaxOnly" "$code" "$log"

# jstack holds itself to its own rules: every requirement in the repo, the display's included, says how it is held,
# and no source count rises. The check walks the tree from the repo root and skips node_modules.
log="$logs/invariants-check.log"
node jstack/invariants/invariants.ts --check >"$log" 2>&1
code=$?
[ "$code" -eq 0 ] && echo "every requirement held, no source count over its baseline" >>"$log"
report "invariants --check" "$code" "$log"

[ "$failed" -eq 0 ]
