#!/bin/bash -p
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin
[ "$#" -eq 2 ] || { printf 'Usage: bash chipolata/install-smoke.sh BUN_PATH CODEX_PATH\n' >&2; exit 1; }
source_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
scratch=$(mktemp -d /private/tmp/chipolata-smoke.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM

mkdir "$scratch/workspace" "$scratch/home" "$scratch/source" "$scratch/source/chipolata"
cp "$source_root"/chipolata/{install.sh,package.json,*.ts} "$scratch/source/chipolata/"
ln -s "$source_root/chipolata/skills" "$scratch/source/chipolata/skills"
ln -s "$source_root/jstack" "$source_root/packages" "$scratch/source/"
installer=$scratch/source/chipolata/install.sh
prefix="$scratch/private install"
launcher="$prefix/bin/chipolata"
install_from_fixture() {
  env -i HOME="$scratch/home" PATH=/usr/bin:/bin /bin/bash -p "$installer" --bun "$1" --codex "$2" "${@:3}"
}
refuses() {
  local reason=$1
  shift
  if install_from_fixture "$@" > "$scratch/refusal" 2>&1; then
    printf 'Expected installer refusal: %s\n' "$reason" >&2
    exit 1
  fi
  grep -Fq "$reason" "$scratch/refusal" || { cat "$scratch/refusal" >&2; exit 1; }
}
printf 'outside the install\n' > "$scratch/keep"
ln -s "$scratch/keep" "$scratch/occupied"
refuses 'will not replace an existing path' "$@" --prefix "$scratch/occupied"
refuses 'not a private managed Chipolata installation' "$@" --prefix "$scratch/occupied" --upgrade
[ -L "$scratch/occupied" ]
[ "$(cat "$scratch/keep")" = 'outside the install' ]

mkdir "$scratch/unmanaged"
printf 'unmanaged\n' > "$scratch/unmanaged/keep"
refuses 'not a private managed Chipolata installation' "$@" --prefix "$scratch/unmanaged" --upgrade
[ "$(cat "$scratch/unmanaged/keep")" = unmanaged ]
refuses 'the prefix must not be a sign-in or session directory' "$@" --prefix "$scratch/home/.chipolata-codex"

install_from_fixture "$@" --prefix "$prefix"
[ -x "$prefix/libexec/codex-code-mode-host" ]
notice="$prefix/share/chipolata/skills/ponytail/LICENSE"
cmp "$source_root/chipolata/skills/ponytail/LICENSE" "$notice"
refuses 'will not replace an existing path' "$@" --prefix "$prefix"
chmod 755 "$prefix"
refuses 'not a private managed Chipolata installation' "$@" --prefix "$prefix" --upgrade
chmod 700 "$prefix"
cd "$scratch/workspace"
env -i HOME="$scratch/home" PATH=/usr/bin:/bin "$launcher" --help | grep -F 'Usage: chipolata'
printf 'local smoke input\n' > input.txt
printf 'protected smoke input\n' > .env
validate_installed() {
  env -i HOME="$1" PATH=/usr/bin:/bin "$launcher" --validate-config \
    --allow-write input.txt --check 'smoke=echo smoke-command-ran; exit 99' --check-path input.txt \
    > "$scratch/validation"
  grep -Fx 'Access: workspace-write' "$scratch/validation"
  grep -Fx 'Write scope: "input.txt"' "$scratch/validation"
  grep -Fx 'Checks: smoke' "$scratch/validation"
  grep -Fx 'Check inputs: "input.txt"' "$scratch/validation"
  if grep -Fq 'smoke-command-ran' "$scratch/validation"; then return 1; fi
  [ ! -e "$1/.chipolata-sessions" ] && [ ! -e "$1/.chipolata-codex" ]
}
validate_installed "$scratch/home"

# Empty environment and home: exercise the installed operator tools without signing in.
env -i HOME="$scratch/home" PATH=/usr/bin:/bin NO_COLOR=1 TERM=dumb CHIPOLATA="$launcher" SESSION_ID_FILE="$scratch/session-id" /usr/bin/expect <<'EXPECT'
set timeout 5
proc see {text} {
  expect {
    -ex $text { return }
    timeout { puts stderr "Timed out waiting for: $text"; exit 1 }
    eof { puts stderr "Closed before: $text"; exit 1 }
  }
}
spawn -noecho $env(CHIPOLATA) --read-only
see "Ask: "
send -- "/read input.txt\r"
see "local smoke input"
see "Ask: "
send -- "/run /bin/cat input.txt\r"
see "local smoke input"
see "Command passed."
see "Ask: "
send -- "/run /bin/cat .env\r"
expect {
  -ex "protected smoke input" { puts stderr "Confined command read .env"; exit 1 }
  -re {Command exited [1-9][0-9]*\.} {}
  timeout { puts stderr "Timed out waiting for a denied command"; exit 1 }
  eof { puts stderr "Closed before the denied command completed"; exit 1 }
}
see "Ask: "
send -- "/session\r"
expect {
  -re {Session ([0-9a-f-]{36})} {
    set file [open $env(SESSION_ID_FILE) w]
    puts $file $expect_out(1,string)
    close $file
  }
  timeout { puts stderr "Timed out waiting for the session ID"; exit 1 }
  eof { puts stderr "Closed before the session ID"; exit 1 }
}
see "Ask: "
send -- "/quit\r"
expect {
  eof {}
  timeout { puts stderr "Chipolata did not exit"; exit 1 }
}
set result [wait]
if {[llength $result] != 4 || [lindex $result 2] != 0 || [lindex $result 3] != 0} {
  puts stderr "Chipolata did not exit successfully: $result"
  exit 1
}
EXPECT
session=$(cat "$scratch/session-id")
mkdir "$scratch/home/.chipolata-codex"
printf 'profile data outside the install\n' > "$scratch/home/.chipolata-codex/keep"
before=$(stat -f %i "$prefix")
cp "$scratch/source/chipolata/cli.ts" "$scratch/cli.ts"
printf 'throw new Error("broken staged launcher");\n' > "$scratch/source/chipolata/cli.ts"
refuses 'the staged launcher did not start' "$@" --prefix "$prefix" --upgrade
[ "$(stat -f %i "$prefix")" = "$before" ]
cmp "$source_root/chipolata/skills/ponytail/LICENSE" "$notice"
env -i HOME="$scratch/home" PATH=/usr/bin:/bin "$launcher" --help | grep -F 'Usage: chipolata'
mv "$scratch/cli.ts" "$scratch/source/chipolata/cli.ts"
install_from_fixture "$@" --prefix "$prefix" --upgrade
[ "$(stat -f %i "$prefix")" != "$before" ]
[ "$(cat "$scratch/home/.chipolata-codex/keep")" = 'profile data outside the install' ]

rm -rf "$scratch/source"
cmp "$source_root/chipolata/skills/ponytail/LICENSE" "$notice"
mkdir "$scratch/offline-home"
validate_installed "$scratch/offline-home"
env -i HOME="$scratch/home" PATH=/usr/bin:/bin "$launcher" --inspect "$session" | grep -Fq '"type":"ready"'
env -i HOME="$scratch/home" PATH=/usr/bin:/bin NO_COLOR=1 TERM=dumb CHIPOLATA="$launcher" SESSION_ID="$session" /usr/bin/expect <<'EXPECT'
set timeout 5
spawn -noecho $env(CHIPOLATA) --resume $env(SESSION_ID)
expect {
  -ex "Ask: " { send -- "/quit\r" }
  timeout { puts stderr "Timed out resuming the upgraded install"; exit 1 }
  eof { puts stderr "Closed before the upgraded install resumed"; exit 1 }
}
expect {
  eof {}
  timeout { puts stderr "Upgraded Chipolata did not exit"; exit 1 }
}
set result [wait]
if {[llength $result] != 4 || [lindex $result 2] != 0 || [lindex $result 3] != 0} {
  puts stderr "Upgraded Chipolata did not exit successfully: $result"
  exit 1
}
EXPECT
printf 'Fresh-HOME install, bundled licence, offline config validation, confined tools, failed and successful upgrades, and standalone resume passed.\n'
