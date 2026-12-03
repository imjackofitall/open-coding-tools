#!/bin/bash -p
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin
fail() { printf 'chipolata live smoke: %s\n' "$*" >&2; exit 1; }
[ "$#" -eq 2 ] && [ "$1" = --use-saved-sign-in ] ||
  fail 'Usage: /bin/bash -p chipolata/install-live-smoke.sh --use-saved-sign-in /absolute/prefix/bin/chipolata'
launcher=$2
case "$launcher" in /*/bin/chipolata) ;; *) fail 'supply an absolute installed launcher path' ;; esac
[ -x "$launcher" ] || fail 'the installed launcher is not executable'
profile=${HOME:?}/.chipolata-codex
[ -d "$profile" ] && [ ! -L "$profile" ] && [ -f "$profile/auth.json" ] && [ ! -L "$profile/auth.json" ] ||
  fail 'requires an existing saved Chipolata sign-in; this script does not sign in or copy credentials'

scratch=$(mktemp -d /private/tmp/chipolata-live-smoke.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
cd "$scratch"
nonce=$(/usr/bin/uuidgen)
printf '%s\n' "$nonce" > input.txt

# No browser login, workspace writes, checks, or live data in the synthetic workspace.
session=$(env -i HOME="$HOME" PATH=/usr/bin:/bin NO_COLOR=1 TERM=dumb CHIPOLATA="$launcher" NONCE="$nonce" /usr/bin/expect <<'EXPECT'
log_user 0
set timeout 10
proc see {text} {
  expect {
    -ex $text { return }
    timeout { puts stderr "Timed out waiting for: $text"; exit 1 }
    eof { puts stderr "Closed before: $text"; exit 1 }
  }
}
proc quit {} {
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
}
spawn -noecho $env(CHIPOLATA) --task "Use read_file on lines 1 to 1 of input.txt, then reply with just its first line. Do not do anything else."
set timeout 90
see $env(NONCE)
set timeout 10
see "Ask: "
send -- "/session\r"
expect {
  -re {Session ([0-9a-f-]{36})} { set session $expect_out(1,string) }
  timeout { puts stderr "Timed out waiting for the session ID"; exit 1 }
  eof { puts stderr "Closed before the session ID"; exit 1 }
}
see "Ask: "
quit
spawn -noecho $env(CHIPOLATA) --resume $session
see $env(NONCE)
see "Ask: "
quit
puts $session
EXPECT
)
env -i HOME="$HOME" PATH=/usr/bin:/bin "$launcher" --inspect "$session" > "$scratch/journal"
grep -Eq '"type":"tool".*"name":"read_file".*"path":"input.txt".*"success":true' "$scratch/journal" ||
  fail "no successful live read in session $session"
grep -Eq '"type":"outcome".*"status":"completed"' "$scratch/journal" || fail "live turn did not complete in session $session"
printf 'Installed saved sign-in, live file read, and resume passed (session %s).\n' "$session"
