package main

import (
	"context"
	"encoding/json"
	"os/exec"
	"slices"
	"syscall"
	"testing"
	"time"
)

// R-JSTK-13 and "Allocations": a launch's group is proved gone after a restart, by another boot session, and when its
// ID is held by a process that started at another time than its watcher. A live group with its own watcher is not.
func TestGroupGoneProofs(t *testing.T) {
	cmd := exec.Command("/bin/sleep", "30")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cmd.Process.Kill(); cmd.Wait() }()
	pgid, start := cmd.Process.Pid, procStart(cmd.Process.Pid)
	if start == "" {
		t.Fatal("no start time for the live group's leader")
	}
	for _, c := range []struct {
		name string
		id   launchIdentity
		gone bool
	}{
		{"the live group with its own watcher", launchIdentity{Boot: bootSession(), PGID: pgid, WatcherStart: start}, false},
		{"a launch from an earlier boot, its group ID now live", launchIdentity{Boot: "an-earlier-boot", PGID: pgid, WatcherStart: start}, true},
		{"the group ID held by a process started at another time", launchIdentity{Boot: bootSession(), PGID: pgid, WatcherStart: "Mon Jan  1 00:00:00 2001"}, true},
		{"a watcher start never read", launchIdentity{Boot: bootSession(), PGID: pgid}, false},
	} {
		if got := groupGone(&c.id); got != c.gone {
			t.Errorf("%s: groupGone = %v, want %v", c.name, got, c.gone)
		}
	}
	cmd.Process.Kill()
	cmd.Wait()
	if !groupGone(&launchIdentity{Boot: bootSession(), PGID: pgid, WatcherStart: start}) {
		t.Error("a group with no live process is not proved gone")
	}
}

// R-JSTK-13: a watcher's start read under one locale and time zone still proves its live group under another, so a
// launcher, a route and a line check that inherit different environments agree that the group is not gone.
func TestGroupGoneAcrossEnvironments(t *testing.T) {
	cmd := exec.Command("/bin/sleep", "30")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cmd.Process.Kill(); cmd.Wait() }()
	t.Setenv("TZ", "Pacific/Kiritimati")
	t.Setenv("LC_ALL", "en_AU.UTF-8")
	id := launchIdentity{Boot: bootSession(), PGID: cmd.Process.Pid, WatcherStart: procStart(cmd.Process.Pid)}
	t.Setenv("TZ", "UTC")
	t.Setenv("LC_ALL", "C")
	if groupGone(&id) {
		t.Fatalf("a live group whose start was read under another time zone reads as gone: %q against %q", id.WatcherStart, procStart(id.PGID))
	}
}

// R-JSTK-13: the line check's settle, not only the proof, stops a confirmed launch recorded in an earlier boot even
// while its group ID is held by a live process, and releases its clean station.
func TestCookSettleStopsALaunchFromAnotherBoot(t *testing.T) {
	ctx := context.Background()
	held := exec.Command("/bin/sleep", "30")
	held.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := held.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { held.Process.Kill(); held.Wait() }()
	code := eventFixture(t)
	station := t.TempDir()
	if _, err := stationRun(ctx, station, "init", "-q"); err != nil {
		t.Fatal(err)
	}
	if _, err := stationRun(ctx, station, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "base"); err != nil {
		t.Fatal(err)
	}
	base, err := stationRun(ctx, station, "rev-parse", "HEAD")
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC().Format(time.RFC3339Nano)
	l := launchRecord{Allocation: "a1", Operation: "k/chiperus/open-1", Kitchen: "k", Card: "PIL-1", Slice: "PIL-1", Holder: "cook", Station: station, Base: base,
		State: "confirmed", History: []launchStep{{"spawned", at}, {"started", at}, {"confirmed", at}},
		Identity: &launchIdentity{Boot: "an-earlier-boot", LauncherPID: held.Process.Pid, LauncherStart: procStart(held.Process.Pid), PGID: held.Process.Pid, WatcherStart: procStart(held.Process.Pid)}}
	st := stationRecord{Slice: "PIL-1", Card: "PIL-1", Path: station, Base: base, Holder: "cook", Allocation: "a1", State: "live"}
	if err := recordCommit(code, l.Operation, 0, launchFile(code, "a1"), l); err != nil {
		t.Fatal(err)
	}
	if err := recordCommit(code, l.Operation, 0, stationFile(code, "PIL-1"), st); err != nil {
		t.Fatal(err)
	}
	if err := cookSettle(ctx, initHost{Home: t.TempDir()}, code); err != nil {
		t.Fatal(err)
	}
	if got, _, _ := launchRead(code, "a1"); got.State != "stopped" {
		t.Errorf("the launch from an earlier boot is %q, not stopped", got.State)
	}
	if got, _, _ := stationRead(code, "PIL-1"); got.State != "released" || got.Holder != "" {
		t.Errorf("its station is %q held by %q, not released", got.State, got.Holder)
	}
	_, events, _ := eventRead(code, "", 0, 0)
	if !slices.ContainsFunc(events, func(e event) bool { return e.Kind == "launch" && e.Subject == "a1" && e.Outcome == "stopped" }) {
		t.Errorf("no launch stopped event: %+v", events)
	}
	if syscall.Kill(held.Process.Pid, 0) != nil {
		t.Error("the settle signalled a group it proved belongs to another boot")
	}
}

// What a card write's finish is handed in its own process: the kitchen it writes in.
type cardWriteKillInput struct{ Code initCheckout }

var (
	cardWriteKillLaunch  = launchRecord{Allocation: "a1", Operation: "k/chiperus/open-1", Kitchen: "k", Card: "PIL-1", Slice: "PIL-1"}
	cardWriteKillRequest = cardRequest{Request: "s1", Verb: "suggest", Text: "needs c2 as well", Paths: []string{"docs/c2.md"}}
	cardWriteKillKey     = operationKey("k", "alloc-a1", "s1")
)

// A suggest's finish in a process of its own, killed by SIGKILL at JSTACK_CRASH_AT.
func TestCardWriteDoneProcess(t *testing.T) {
	var in cardWriteKillInput
	if !crashInput(t, &in) {
		t.Skip("run by the card write kill test")
	}
	rec, err := opRead(opKitchenDir(in.Code), cardWriteKillKey)
	if err != nil || rec == nil {
		t.Fatalf("no operation record: %v", err)
	}
	_, err = cardWriteDone(in.Code, cardWriteKillLaunch, rec, cardWriteKillRequest, "c0ffee")
	t.Fatalf("the card write outlived its crash point: %v", err)
}

// R-JSTK-40: a suggest's finish killed by SIGKILL once its scope record is written, before its receipt, then finished
// again by the launch's stop, leaves scope requested in the log exactly once, before launch stopped, and its receipt.
func TestCardWriteDoneKilledPastItsScopeRecord(t *testing.T) {
	for _, point := range []string{"event-effect", "event-append"} {
		t.Run(point, func(t *testing.T) {
			code := eventFixture(t)
			dir := opKitchenDir(code)
			body, _ := json.Marshal(cardWriteKillRequest)
			if _, err := opCreate(dir, opRecord{ID: cardWriteKillKey, Caller: "alloc-a1", Destination: "k", Route: "card suggest", Request: body, Digest: opDigest(body)}); err != nil {
				t.Fatal(err)
			}
			crashProcess(t, "TestCardWriteDoneProcess", point, cardWriteKillInput{code}, nil)
			rec, err := opRead(dir, cardWriteKillKey)
			if err != nil || rec == nil || rec.Receipt != nil {
				t.Fatalf("the killed write left %+v, %v, not a record without its receipt", rec, err)
			}
			if _, err := cardWriteDone(code, cardWriteKillLaunch, rec, cardWriteKillRequest, "c0ffee"); err != nil {
				t.Fatal(err)
			}
			if err := recordEvents(code, cardWriteKillLaunch.Operation, 9, event{Kind: "launch", Subject: "a1", Outcome: "stopped", Final: true}); err != nil {
				t.Fatal(err)
			}
			events := eventTestAll(t, code)
			var scope []int
			for i, e := range events {
				if e.Kind == "scope" && e.Outcome == "requested" && e.Record == "scope/a1-s1" {
					scope = append(scope, i)
				}
			}
			if len(scope) != 1 || events[len(events)-1].Kind != "launch" {
				t.Errorf("the log holds scope requested at %v, not once before launch stopped: %+v", scope, events)
			}
			if rec, _ := opRead(dir, cardWriteKillKey); rec == nil || rec.Receipt == nil {
				t.Error("the finished write has no receipt")
			}
		})
	}
}
