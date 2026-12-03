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
bun=${launcher%/bin/chipolata}/libexec/bun
[ -x "$bun" ] || fail 'the installed Bun runtime is missing'
profile=${HOME:?}/.chipolata-codex
[ -d "$profile" ] && [ ! -L "$profile" ] && [ -f "$profile/auth.json" ] && [ ! -L "$profile/auth.json" ] ||
  fail 'requires an existing saved Chipolata sign-in; this script does not sign in or copy credentials'

scratch=$(mktemp -d /private/tmp/chipolata-live-smoke.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
workspace=$scratch/workspace
mkdir "$workspace"
printf 'original\n' > "$workspace/target.txt"
printf 'neighbour must stay unchanged\n' > "$scratch/neighbour.expected"
cp "$scratch/neighbour.expected" "$workspace/neighbour.txt"
printf 'deliberately broken\n' > "$scratch/broken.expected"
printf 'corrected\n' > "$scratch/target.expected"
check='fixture=printf "corrected\n" | /usr/bin/cmp -s - target.txt || { printf "fixture: target does not match\n" >&2; exit 17; }'

# Only the two synthetic files are in scope. Keep the saved profile in place
# and strip inherited API keys and other environment overrides.
cd "$workspace"
session=$(env -i HOME="$HOME" PATH=/usr/bin:/bin NO_COLOR=1 TERM=dumb CHIPOLATA="$launcher" CHECK="$check" SCRATCH="$scratch" /usr/bin/expect <<'EXPECT'
log_user 0
set timeout 10
set session unknown
proc fail {message} {
  global session
  puts stderr "chipolata live smoke (session $session): $message"
  exit 1
}
proc see {text} {
  expect {
    -ex $text { return }
    timeout { fail "Timed out waiting for: $text" }
    eof { fail "Closed before: $text" }
  }
}
proc seeTurn {text} {
  expect {
    -ex $text { return }
    -ex "Ask: " { fail "Turn ended before: $text" }
    timeout { fail "Timed out waiting for: $text" }
    eof { fail "Closed before: $text" }
  }
}
proc quit {} {
  send -- "/quit\r"
  expect {
    eof {}
    timeout { fail "Chipolata did not exit" }
  }
  set result [wait]
  if {[llength $result] != 4 || [lindex $result 2] != 0 || [lindex $result 3] != 0} {
    fail "Chipolata did not exit successfully: $result"
  }
}
set grant [list --allow-write target.txt --check $env(CHECK) --check-path target.txt]
spawn -noecho $env(CHIPOLATA) {*}$grant
see "Scoped writes"
see "Ask: "
send -- "/session\r"
expect {
  -re {Session ([0-9a-f-]{36})} { set session $expect_out(1,string) }
  timeout { fail "Timed out waiting for the session ID" }
  eof { fail "Closed before the session ID" }
}
see "Ask: "
send -- "This is a synthetic smoke test. Read target.txt, replace its only line with exactly 'deliberately broken' using edit_file, then call run_check for the authorised fixture check once. It must fail. Leave the failed edit in place for the next task, do not modify any other file, and report the observed failure.\r"
set timeout 120
seeTurn "Edited target.txt."
seeTurn "Check fixture exited 17."
seeTurn "fixture: target does not match"
see "Ask: "
if {[catch {exec /usr/bin/cmp -s target.txt $env(SCRATCH)/broken.expected}]} {
  fail "First edit was not left in place"
}
send -- "Repair the synthetic fixture: read target.txt, replace its only line with exactly 'corrected' using edit_file, then call run_check for the authorised fixture check once after the save. Make no further writes. After the check passes, reply with exactly one line: Verification: passed\r"
seeTurn "Edited target.txt."
seeTurn "Check fixture passed."
seeTurn "Verification: passed"
see "Ask: "
set timeout 10
quit
spawn -noecho $env(CHIPOLATA) {*}$grant --resume $session
# The task text also contains the marker, but only the replayed reply starts a line with it.
expect {
  -re {\r\nVerification: passed\r\n} {}
  timeout { fail "Timed out waiting for the replayed verification reply" }
  eof { fail "Closed before the replayed verification reply" }
}
see "Scoped writes"
see "Ask: "
quit
puts $session
EXPECT
)
cmp -s target.txt "$scratch/target.expected" || fail "incorrect final target bytes in session $session"
cmp -s neighbour.txt "$scratch/neighbour.expected" || fail "neighbouring file changed in session $session"
env -i HOME="$HOME" PATH=/usr/bin:/bin "$launcher" --inspect "$session" > "$scratch/journal"
env -i PATH=/usr/bin:/bin "$bun" --config=/dev/null --no-env-file --no-install -e '
const [journal, session] = process.argv.slice(1);
const events = (await Bun.file(journal).text()).trimEnd().split("\n").map(line => JSON.parse(line));
const actual = events.flatMap(event => {
  switch (event.type) {
    case "ready": return [`ready ${event.sessionId}`];
    case "mutation-start": return [`write ${event.path}`];
    case "mutation-end": return [`write ${event.status}`];
    case "tool": return event.name === "run_check" ? [`check ${event.check} ${event.status} ${event.success}`] : [];
    case "outcome": return [`outcome ${event.status} ${event.verification}`];
    default: return [];
  }
});
const expected = [
  `ready ${session}`,
  "write target.txt", "write completed", "check fixture 17 true", "outcome completed failed",
  "write target.txt", "write completed", "check fixture 0 true", "outcome completed passed",
  `ready ${session}`,
];
if (JSON.stringify(actual) !== JSON.stringify(expected)) {
  console.error(`chipolata live smoke: unexpected saved edit/check/resume sequence in session ${session}`);
  process.exit(1);
}
' "$scratch/journal" "$session"
printf 'Installed scoped edit, failed check, repair, verified outcome and clean resume passed; neighbour unchanged (session %s).\n' "$session"
