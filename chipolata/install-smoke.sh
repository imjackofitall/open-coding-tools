#!/bin/bash -p
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin
[ "$#" -eq 2 ] || { printf 'Usage: bash chipolata/install-smoke.sh CHIPOLATA_BIN CODEX_BIN\n' >&2; exit 1; }
source_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
scratch=$(mktemp -d /private/tmp/chipolata-native-smoke.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$scratch/home" "$scratch/source" "$scratch/source/chipolata" "$scratch/workspace"
cp "$source_root/chipolata/install.sh" "$scratch/source/chipolata/"
ln -s "$source_root/jstack" "$scratch/source/"
installer=$scratch/source/chipolata/install.sh
prefix="$scratch/private install"
launcher="$prefix/bin/chipolata"
install_from_fixture() {
  env -i HOME="$scratch/home" PATH=/usr/bin:/bin /bin/bash -p "$installer" --chipolata "$1" --codex "$2" "${@:3}"
}
refuses() {
  local want=$1 output
  shift
  if output=$(install_from_fixture "$@" 2>&1); then
    printf 'Unexpected install success: %s\n' "$output" >&2
    exit 1
  fi
  grep -Fq "$want" <<<"$output" || { printf '%s\n' "$output" >&2; exit 1; }
}
printf 'outside the install\n' > "$scratch/keep"
ln -s "$scratch/keep" "$scratch/occupied"
refuses 'will not replace an existing path' "$@" --prefix "$scratch/occupied"
refuses 'not a private managed Chipolata installation' "$@" --prefix "$scratch/occupied" --upgrade
[ -L "$scratch/occupied" ]
[ "$(cat "$scratch/keep")" = 'outside the install' ]
refuses 'the prefix must not be a sign-in or session directory' "$@" --prefix "$scratch/home/.chipolata-codex"
install_from_fixture "$@" --prefix "$prefix"
refuses 'will not replace an existing path' "$@" --prefix "$prefix"
[ ! -e "$prefix/libexec/bun" ]
[ -x "$prefix/libexec/codex-code-mode-host" ]
cmp "$1" "$launcher"
mkdir "$scratch/home/.chipolata-codex"
printf 'private account state\n' > "$scratch/home/.chipolata-codex/keep"
inode=$(stat -f %i "$prefix")
refuses 'the staged launcher did not show usage' "$2" "$2" --prefix "$prefix" --upgrade
[ "$(stat -f %i "$prefix")" = "$inode" ]
install_from_fixture "$@" --prefix "$prefix" --upgrade
[ "$(stat -f %i "$prefix")" != "$inode" ]
[ "$(cat "$scratch/home/.chipolata-codex/keep")" = 'private account state' ]

# Launch outside the installer source, with no Bun or saved sign-in.
cd "$scratch/workspace"
printf 'native offline smoke input\n' > input.txt
printf 'protected input must stay hidden\n' > .env
env -i HOME="$scratch/home" PATH=/usr/bin:/bin "$launcher" --validate-config \
  --allow-write input.txt --check 'read=/usr/bin/test -r input.txt' | grep -Fx 'Checks: read'
env -i HOME="$scratch/home" PATH=/usr/bin:/bin TERM=xterm-ghostty CHIPOLATA="$launcher" /usr/bin/expect <<'EXPECT'
set timeout 5
log_user 0
proc fail {code} { global expect_out; send_user "$expect_out(buffer)\n"; exit $code }
spawn -noecho /bin/sh -c {/bin/stty rows 24 cols 100 && exec "$CHIPOLATA"}
match_max 65536
expect {
    -exact {Ready} {}
    timeout {fail 1}
    eof {fail 1}
}
send -- "/read input.txt\r"
expect {
    -exact {native offline smoke input} {}
    timeout {fail 2}
    eof {fail 2}
}
send -- "/read .env\r"
expect {
    -exact {protected input must stay hidden} {exit 3}
    -exact {Protected or invalid workspace path} {}
    timeout {fail 4}
    eof {fail 4}
}
send -- "/quit\r"
expect {
    eof {}
    timeout {fail 5}
}
exit [lindex [wait] 3]
EXPECT
printf 'Native install and atomic upgrade passed; offline scope validation and confined reads passed without Bun.\n'
