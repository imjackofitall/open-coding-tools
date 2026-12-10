package main

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Chipolata's integration fixture supplies allocation data, not its own version of the wire request.
func TestManagedWriterRequestFixture(t *testing.T) {
	payload := os.Getenv("JSTACK_MANAGED_WRITER_FIXTURE")
	if payload == "" {
		t.Skip("run by the managed_v2 integration test")
	}
	var in struct {
		Launch       launchRecord
		Git, Request string
	}
	if err := json.Unmarshal([]byte(payload), &in); err != nil {
		t.Fatal(err)
	}
	head, err := stationRun(t.Context(), in.Launch.Station, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(in.Request, managedWriterRequest(in.Launch, head, in.Git), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestStationMergePreservesIgnoredFiles(t *testing.T) {
	for _, tc := range []struct {
		name, local, incoming string
		block                 bool
	}{
		{"same path", "local.txt", "local.txt", true},
		{"directory replaced by file", "cache/data", "cache", true},
		{"file replaced by directory", "output", "output/data", true},
		{"unrelated path", "local.txt.bak", "local.txt", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			chefTestGit(t, "init", "-q", "--initial-branch=main", root)
			chefTestGit(t, "-C", root, "commit", "-qm", "base", "--allow-empty")
			base := strings.TrimSpace(chefTestGit(t, "-C", root, "rev-parse", "HEAD"))
			code, err := initIdentity(root)
			if err != nil {
				t.Fatal(err)
			}
			const slice = "PIL-1"
			const branch = "refs/heads/slice/" + slice
			l := launchRecord{Card: slice, Slice: slice, Station: stationPath(code, slice), Base: base}
			const main = "refs/heads/main"
			if _, err := stationMake(t.Context(), code, l, main); err != nil {
				t.Fatal(err)
			}
			incoming := filepath.Join(root, tc.incoming)
			if err := os.MkdirAll(filepath.Dir(incoming), 0700); err != nil {
				t.Fatal(err)
			}
			writeReleaseFixture(t, incoming, []byte("from main\n"))
			chefTestGit(t, "-C", root, "add", "--", tc.incoming)
			chefTestGit(t, "-C", root, "commit", "-qm", "main moves")
			l.Merge = strings.TrimSpace(chefTestGit(t, "-C", root, "rev-parse", main))

			local := filepath.Join(l.Station, tc.local)
			if err := os.MkdirAll(filepath.Dir(local), 0700); err != nil {
				t.Fatal(err)
			}
			writeReleaseFixture(t, local, []byte("keep locally\n"))
			if err := os.MkdirAll(filepath.Join(l.Station, ".git/info"), 0700); err != nil {
				t.Fatal(err)
			}
			writeReleaseFixture(t, filepath.Join(l.Station, ".git/info/exclude"), []byte("/"+tc.local+"\n"))
			err = stationMerge(t.Context(), code, &l, main)
			if tc.block {
				if err == nil || !strings.Contains(err.Error(), "cannot safely update the station") {
					t.Errorf("merge error = %v, want an overwrite refusal", err)
				}
				if head := strings.TrimSpace(chefTestGit(t, "-C", l.Station, "rev-parse", branch)); head != base || l.Base != base {
					t.Errorf("refused merge moved the branch or base: HEAD %s, base %s, want %s", head, l.Base, base)
				}
			} else if err != nil || l.Base != l.Merge {
				t.Errorf("merge with an unrelated ignored file: %v, base %s, want %s", err, l.Base, l.Merge)
			} else if parents := strings.TrimSpace(chefTestGit(t, "-C", l.Station, "show", "-s", "--format=%P", branch)); parents != base+" "+l.Merge {
				t.Errorf("merge parents = %q, want %s %s", parents, base, l.Merge)
			}
			if status := chefTestGit(t, "-C", l.Station, "status", "--porcelain"); status != "" {
				t.Errorf("station status = %q, want clean", status)
			}
			if data, err := os.ReadFile(local); err != nil || string(data) != "keep locally\n" {
				t.Errorf("local file = %q, err %v", data, err)
			}
		})
	}
}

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

func TestFinaliseRefusalReason(t *testing.T) {
	f := newChefFixture(t)
	f.bind("fixture")
	b := f.live()
	code, ctx := f.place.code, f.place.ctx
	home, err := filepath.EvalSymlinks(f.place.account)
	if err != nil {
		t.Fatal(err)
	}
	host := initHost{Home: home, Grants: filepath.Join(home, "grants"), Executable: filepath.Join(home, "bin", "jstack"), Owner: uint32(os.Getuid())}
	writeSkillFixture(t, host.Executable, "fixture launcher")
	program, err := initProgramID(host.Executable)
	if err != nil {
		t.Fatal(err)
	}
	if installed := chefInitImageExec(f.place, host.Grants, host.Owner, program, chefTestImageArgs("img-1"), f.now, chefTestSigner(f.key), io.Discard); installed.Exit != 0 {
		t.Fatalf("install fixture: %+v", installed)
	}
	grant, err := chefSetActor(ctx, host, code.Root, hex.EncodeToString(f.key.Public().(ed25519.PublicKey)), func(_ ed25519.PublicKey, data []byte) ([]byte, error) {
		return ed25519.Sign(f.key, data), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, state, ended, reason string }{
		{"unconfirmed", "started", "", "the launch is started, not confirmed"},
		{"ended", "confirmed", "checkout revoked", "The allocation has ended: checkout revoked"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			l := launchRecord{Allocation: tc.name, Kitchen: b.Binding.Kitchen, Card: "PIL-1", Station: code.Root, State: tc.state, Ended: tc.ended,
				Actor: chefActor{Generation: grant.Generation, Key: grant.PublicKey, Binding: b.Digest, BindingGeneration: b.Generation}}
			if err := recordCommit(code, "fixture", 0, launchFile(code, l.Allocation), l); err != nil {
				t.Fatal(err)
			}
			ask, send, err := os.Pipe()
			if err != nil {
				t.Fatal(err)
			}
			defer send.Close()
			reply, answer, err := os.Pipe()
			if err != nil {
				ask.Close()
				t.Fatal(err)
			}
			defer reply.Close()
			if _, err := send.Write([]byte{1}); err != nil {
				t.Fatal(err)
			}
			send.Close()
			(&launcher{ctx: ctx, host: host, code: code, id: l.Allocation}).finalise(ask, answer)
			got, err := io.ReadAll(reply)
			if err != nil || len(got) != 1 || got[0] != 0 {
				t.Fatalf("finalise reply %v: %v, want [0]", got, err)
			}
			var d finaliseDecision
			found, err := recordRead(finaliseFile(code, l.Allocation), &d)
			if err != nil || !found || d.Answer != "no" || d.Reason != tc.reason {
				t.Fatalf("finalise decision %+v: %v, want no with reason %q", d, err, tc.reason)
			}
		})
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
