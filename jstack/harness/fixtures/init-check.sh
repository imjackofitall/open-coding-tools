#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.."

go=${GO:-go}
if [[ -z ${GO:-} && -x .scratch/toolchains/go1.27.4/bin/go ]]; then
  go=$PWD/.scratch/toolchains/go1.27.4/bin/go
fi
export GO=$go

go_check() {
  GOTOOLCHAIN=local GO111MODULE=off CGO_ENABLED=0 "$go" test ./jstack/cli/go -count=1 -run "$1"
}

case ${1:-} in
  adapters)
    go_check '^TestInit(Identity|LaunchRefusesCheckoutBinary)'
    bun --no-env-file test jstack/runtimes/omp/nodeterm-status.test.ts jstack/executive-chef/canvas.test.ts
    ;;
  trust)
    go_check '^TestInit(Grant|Identity)'
    ;;
  launch)
    export JSTACK_INIT_VM_TEST_SOCKET=${JSTACK_INIT_VM_TEST_SOCKET:-$HOME/.docker/run/docker.sock}
    if [[ ! -S $JSTACK_INIT_VM_TEST_SOCKET ]]; then
      printf 'Start local Docker Desktop before checking the confined launcher: %s\n' "$JSTACK_INIT_VM_TEST_SOCKET" >&2
      exit 2
    fi
    go_check '^TestInit(Launch|Provider|VMIntegration|VMRejectsUnsafeInputs)'
    bun --no-env-file test jstack/runner jstack/executive-chef/open-cook.test.ts jstack/executive-chef/canvas.test.ts
    ;;
  wiring)
    go_check '^Test(InitGrant|CopyCLIRequiresApprovalOnlyForWrites)'
    bun --no-env-file test prep/test/failures.test.js prep/test/fixes.test.js
    bun --no-env-file test --timeout 15000 --test-name-pattern 'the team step proposes|undo puts core.hooksPath back' \
      prep/test/team.test.js prep/test/undo.test.js
    ;;
  *) printf 'usage: bash init-check.sh {adapters|trust|launch|wiring}\n' >&2; exit 2 ;;
esac
