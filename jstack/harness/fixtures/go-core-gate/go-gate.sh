#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec "${GO_CORE:?set GO_CORE to the Go gate binary}" test "$@"
