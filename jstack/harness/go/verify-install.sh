#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd -P)
cd "$root"
ref=9c28a34708de5d571a8d2faef5c5293c258e7c5b
[[ -n ${GO:-} ]] || GO=${COOK_ORCH:+${COOK_ORCH%/orchestration}/toolchains/go1.27.4/bin/go}
GO=$(command -v "${GO:-go}") || { echo 'Set GO to the pinned Go 1.27.4 executable.' >&2; exit 2; }
[[ $GO = /* ]] || GO=$PWD/$GO

# The station runner provides pinned Go, but not the cook's PATH.
pinned_bun=${GO%/go1.27.4/bin/go}/bun1.4.5/bin/bun
if [[ -z ${BUN:-} && $GO == */go1.27.4/bin/go && -x $pinned_bun ]]; then BUN=$pinned_bun; fi
BUN=$(command -v "${BUN:-bun}") || { echo 'Set BUN to the pinned Bun 1.4.5 executable.' >&2; exit 2; }
[[ $BUN = /* ]] || BUN=$PWD/$BUN
jq=$(command -v jq) || { echo 'Install jq for the archived Bash hook replay.' >&2; exit 2; }
[[ $jq = /* ]] || jq=$PWD/$jq
[[ $("$BUN" --version) == 1.4.5 ]] || { echo 'Set BUN to the pinned Bun 1.4.5 executable.' >&2; exit 2; }
"$BUN" --no-install --no-env-file -e 'require.resolve("typescript/package.json", { paths: [process.cwd() + "/jstack/dashboard"] })' ||
  { echo 'Run bun run install:frozen in the source checkout.' >&2; exit 2; }

export BUN GO LC_ALL=C

work=$(mktemp -d "${TMPDIR:-/tmp}/jstack-install-check.XXXXXXXX")
work=$(cd "$work" && pwd -P)
trap 'rm -rf -- "$work"' EXIT
source=$work/source
kitchen=$work/kitchen
export JSTACK_BUN_BASELINE=$work/reference
mkdir -p "$source" "$kitchen/.plans/studio/cards" "$JSTACK_BUN_BASELINE" "$work/bin" "$work/home" "$work/empty"
git archive "$ref" | tar -xf - -C "$JSTACK_BUN_BASELINE"
rsync -a --exclude=.git --exclude=.scratch --exclude=node_modules --exclude=.next \
  jstack packages docs prep package.json bun.lock "$source/"
for checkout in "$source" "$JSTACK_BUN_BASELINE"; do
  ln -s "$root/node_modules" "$checkout/node_modules"
  [[ ! -d $root/jstack/dashboard/node_modules ]] || ln -s "$root/jstack/dashboard/node_modules" "$checkout/jstack/dashboard/node_modules"
done
ln -s "$root/node_modules" "$kitchen/node_modules"
ln -s "$BUN" "$work/bin/bun"
export PATH="$work/bin:/usr/bin:/bin:/usr/sbin:/sbin" HOME="$work/home"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@example.test
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
unset JSTACK_ROOT JSTACK_NATIVE_DIR JSTACK_BUN JSTACK_INVARIANTS NODETERM_NODE_ID
unset COOK_SLICE COOK_ORCH
unset GIT_DIR GIT_COMMON_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG_COUNT
if command -v node || command -v npm; then echo 'production replay must not find Node or npm' >&2; exit 1; fi
printf 'Runtime PATH: Bun %s, Git, system commands; neither Node nor npm\n' "$(bun --revision)"

printf '/.scratch/\n/node_modules\n/jstack/dashboard/node_modules\n' >"$source/.gitignore"
printf '/.scratch/\n/node_modules\n' >"$kitchen/.gitignore"
printf '%s\n' '---' 'title: Studio' 'prefix: PS' 'status: active' '---' '# Studio' >"$kitchen/.plans/studio/README.md"
for checkout in "$source" "$kitchen"; do
  git -C "$checkout" init -q --template= -b main
  git -C "$checkout" add .
  git -C "$checkout" -c maintenance.auto=false -c gc.auto=0 commit -qm fixture
done
bash "$source/jstack/harness/go/install.sh" "$kitchen"
sbin=$source/.scratch/jstack-bin
kbin=$kitchen/.scratch/jstack-bin
for tool in jstack go-core invariants git-gate tool-hooks; do
  cmp "$sbin/$tool" "$kbin/$tool"
  printf '%s  %s\n' "$(shasum -a 256 "$sbin/$tool" | cut -d ' ' -f 1)" "$tool"
done

bash "$source/jstack/harness/go/verify-installed-project.sh" "$sbin/jstack"
bun --no-install --no-env-file "$source/jstack/harness/go/installed.ts" "$source" "$kitchen" "$work/empty"
bun --no-install --no-env-file "$source/jstack/harness/fixtures/go-git-gate/installed.ts" "$kitchen"
linked=$work/linked
git -C "$source" worktree add -q --detach "$linked" HEAD
ln -sn "$root/node_modules" "$linked/node_modules"
bun --no-install --no-env-file "$linked/jstack/cli/jstack.ts" check --kitchen "$kitchen"
bash "$linked/jstack/test.sh" --help
printf 'Linked checkout: CLI and Core find the main checkout install without a rebuild.\n'
JSTACK_NATIVE_DIR="$sbin" bash "$source/jstack/harness/fixtures/go-core-gate/verify.sh" --production
bash "$root/jstack/harness/fixtures/go-core-gate/verify.sh" --reference

bun --no-install --no-env-file "$JSTACK_BUN_BASELINE/jstack/harness/fixtures/core-commands/replay.ts"
bun --no-install --no-env-file "$source/jstack/harness/fixtures/go-kitchen/replay.ts" parity "$sbin/jstack" "$sbin/invariants" "$kbin/jstack"
bash "$source/jstack/harness/fixtures/go-git-gate/verify.sh" "$sbin"
ln -sn "$jq" "$work/bin/jq"
bash "$source/jstack/harness/fixtures/go-tool-hooks/verify.sh" "$sbin"
bun --no-install --no-env-file "$source/jstack/harness/go/replay.ts" "$sbin/invariants" "$(command -v git)" parity
bash "$source/jstack/cli/go/build-order.test.sh"

"$sbin/invariants" --root "$source" --check
(cd "$source" && bun test --test-name-pattern 'CLI-1|REQ-[1-7]|sync and check|wires every gate|SYNC-6|RESULTS-1|the real jstack synced' \
  jstack/cli/jstack.test.ts jstack/cli/results.test.ts jstack/invariants/invariants.test.ts)
printf 'Assembled native install and reference replays passed.\n'
