package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func putPlayPenStopFixture(t *testing.T, code initCheckout, path string, value any) {
	t.Helper()
	if err := recordCommit(code, "fixture", 0, path, value); err != nil {
		t.Fatal(err)
	}
}

func readPlayPenStopLaunch(t *testing.T, code initCheckout, id string) launchRecord {
	t.Helper()
	l, found, err := launchRead(code, id)
	if err != nil || !found {
		t.Fatalf("reading launch %s: found %t, err %v", id, found, err)
	}
	return l
}

func TestPlayPenStopParksExactWriter(t *testing.T) {
	f := newChefFixture(t)
	f.bind("fixture")
	b := f.live()
	f.config("trail = \".plans/trail\"\n\n[team]\npark_minutes = 5\n")
	code := f.place.code
	host := initHost{Grants: filepath.Join(f.place.account, "grants")}
	const id, other = "10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"
	const card = "PIL-1"
	station := stationPath(code, card)
	work := filepath.Join(station, "work.txt")
	writeSkillFixture(t, work, "work in progress")
	for i, allocation := range []string{id, other} {
		l := launchRecord{Allocation: allocation, Kitchen: b.Binding.Kitchen, Card: card, Slice: card, Station: station,
			State: "confirmed", History: []launchStep{{"confirmed", time.Unix(int64(i), 0).UTC().Format(time.RFC3339)}}}
		putPlayPenStopFixture(t, code, launchFile(code, allocation), l)
	}

	before := time.Now().Truncate(time.Second)
	if err := playPenStop(t.Context(), host, code, id); err != nil {
		t.Fatal(err)
	}
	l := readPlayPenStopLaunch(t, code, id)
	if l.State != "confirmed" || l.Park == nil || l.Park.Operation != b.Binding.Kitchen+"/jstack/play-pen-stop-"+id {
		t.Fatalf("stop request must park, not end, the selected launch: state %q, park %+v", l.State, l.Park)
	}
	deadline, err := time.Parse(time.RFC3339, l.Park.Deadline)
	if min, max := before.Add(5*time.Minute), time.Now().Add(5*time.Minute); err != nil || deadline.Before(min) || deadline.After(max) {
		t.Fatalf("writer must get its configured five minutes to park: %s (%v)", l.Park.Deadline, err)
	}
	if l := readPlayPenStopLaunch(t, code, other); l.Park != nil || l.State != "confirmed" {
		t.Fatalf("stop request changed another allocation of the same slice: state %q, park %+v", l.State, l.Park)
	}
	if data, err := os.ReadFile(work); err != nil || string(data) != "work in progress" {
		t.Fatalf("stop request changed station work: %q (%v)", data, err)
	}

	// A retry must neither extend the deadline nor require the settings used to accept the first stop.
	f.config("trail = \".plans/trail\"\n")
	if err := playPenStop(t.Context(), host, code, id); err != nil {
		t.Fatal(err)
	}
	if retry := readPlayPenStopLaunch(t, code, id); retry.Park == nil || *retry.Park != *l.Park {
		t.Fatalf("retry changed an accepted stop: %+v, want %+v", retry.Park, l.Park)
	}
}

func TestPlayPenStopRefusesUnknownInvalidOrAlreadyParking(t *testing.T) {
	const id = "10000000-0000-4000-8000-000000000001"
	const other = "10000000-0000-4000-8000-000000000002"
	const existingPark = "demo/chiperus/park-1"
	for _, tc := range []struct {
		name, request, allocation, state, reason string
		park                                     *launchPark
	}{
		{name: "path instead of allocation", request: "../launches/" + id, reason: "full allocation ID"},
		{name: "unknown allocation", request: id, reason: "no launch"},
		{name: "mismatched record", request: id, allocation: other, state: "confirmed", reason: "invalid launch"},
		{name: "unknown state", request: id, allocation: id, state: "corrupt", reason: "invalid launch"},
		{name: "another operation owns park", request: id, allocation: id, state: "confirmed", reason: "already parking",
			park: &launchPark{Operation: existingPark, Deadline: "2026-12-10T00:00:00Z"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code := eventFixture(t)
			if tc.allocation != "" {
				l := launchRecord{Allocation: tc.allocation, Kitchen: "demo", State: tc.state, Park: tc.park}
				putPlayPenStopFixture(t, code, launchFile(code, id), l)
			}
			if err := playPenStop(t.Context(), initHost{}, code, tc.request); err == nil || !strings.Contains(err.Error(), tc.reason) {
				t.Fatalf("stop returned %v, want refusal mentioning %q", err, tc.reason)
			}
			if tc.park != nil {
				if l := readPlayPenStopLaunch(t, code, id); l.Park == nil || *l.Park != *tc.park {
					t.Fatalf("refused stop changed another operation's park: %+v", l.Park)
				}
			}
		})
	}
}

func TestPlayPenStopDoesNotRelaunchDeliberatelyStoppedReview(t *testing.T) {
	code := eventFixture(t)
	const stopped, ordinary = "10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"
	const kitchen, revision = "demo", "check-revision"
	ctx, host := t.Context(), initHost{}
	group := exec.Command("/bin/cat")
	group.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	input, err := group.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := group.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if group.ProcessState == nil {
			input.Close()
			group.Wait()
		}
	}()
	pid, start := group.Process.Pid, procStart(group.Process.Pid)
	identity := &launchIdentity{Boot: bootSession(), LauncherPID: pid, LauncherStart: start, PGID: pid, WatcherStart: start}
	c := chefCall{code: code, binding: &bindingFile{Binding: bindingRequest{Kitchen: kitchen}, Managed: &bindingScopeRequest{CheckRevision: revision}}}
	var stations []stationRecord
	res := reservations{Slices: map[string]reservation{}}
	for _, item := range []struct {
		id, card, state, prefix string
		identity                *launchIdentity
	}{
		{stopped, "PIL-1", "confirmed", "a", identity},
		{ordinary, "PIL-2", "stopped", "b", nil},
	} {
		candidate := strings.Repeat(item.prefix, 40)
		l := launchRecord{Allocation: item.id, Kitchen: kitchen, Card: item.card, Role: "review", State: item.state,
			History: []launchStep{{"confirmed", nowText()}}, Identity: item.identity,
			Review: &launchReview{Candidate: candidate, Slice: item.card, Receipt: item.card}}
		putPlayPenStopFixture(t, code, launchFile(code, item.id), l)
		putPlayPenStopFixture(t, code, filepath.Join(cookRecords(code), "gates", item.card+".json"), map[string]string{
			"candidate": candidate, "receipt": item.card, "kitchen": kitchen, "check_revision": revision, "outcome": "passed",
		})
		stations = append(stations, stationRecord{Card: item.card, Slice: item.card, State: "sealed", Candidate: candidate, Allocation: item.card})
		res.Slices[item.card] = reservation{Card: item.card, Allocation: item.card}
	}
	putPlayPenStopFixture(t, code, reservationsFile(code), res)

	if err := playPenStop(ctx, host, code, stopped); err != nil {
		t.Fatal(err)
	}
	l := readPlayPenStopLaunch(t, code, stopped)
	if l.Park == nil || l.State != "confirmed" || l.Review.Retired != "" {
		t.Fatalf("request alone must not prove a review stopped: state %q, park %+v, review %+v", l.State, l.Park, l.Review)
	}
	if deadline, err := time.Parse(time.RFC3339, l.Park.Deadline); err != nil || deadline.After(time.Now()) {
		t.Fatalf("read-only reviewer can be stopped on the next watcher tick: deadline %q (%v)", l.Park.Deadline, err)
	}
	if groupGone(l.Identity) {
		t.Fatal("recording a review stop ended the group instead of leaving it to the launcher")
	}
	if err := input.Close(); err != nil {
		t.Fatal(err)
	}
	if err := group.Wait(); err != nil {
		t.Fatal(err)
	}
	unlock, err := cookSlotsLock(code)
	if err != nil {
		t.Fatal(err)
	}
	settleErr := cookSettle(ctx, host, code)
	unlock()
	if settleErr != nil {
		t.Fatal(settleErr)
	}
	l = readPlayPenStopLaunch(t, code, stopped)
	if l.State != "stopped" || l.Review.Retired == "" {
		t.Fatalf("normal stop proof must retire the reviewer: state %q, review %+v", l.State, l.Review)
	}
	if err := playPenStop(ctx, host, code, ordinary); err != nil {
		t.Fatalf("already stopped allocation must be idempotent: %v", err)
	}
	if hints, err := reviewRelaunches(c, stations); err != nil || len(hints) != 1 || hints[0]["allocation"] != ordinary {
		t.Fatalf("only the ordinary stopped review may relaunch automatically: %+v (%v)", hints, err)
	}
}
