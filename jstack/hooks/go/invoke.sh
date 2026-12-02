#!/usr/bin/env bash
top=$(cd -- "${BASH_SOURCE[0]%/*}/../.." && pwd -P) || exit 2
. "$top/hooks/_native" || exit 2
jstack_native_path "$top" tool-hooks || exit 2
export JSTACK_ROOT=${top%/*}
exec "$_jstack_bin" "$@"
