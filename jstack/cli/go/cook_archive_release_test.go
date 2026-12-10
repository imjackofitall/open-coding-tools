package main

// An archived card's stopped slice gives its paths back to the launch that needs them (architecture.md, "Path
// reservations"), and resume_cook reconciles a dirty station again (api-contract.md, the station reconcile row).
//
// The seam is Chiperus's open_cook and resume_cook as Chipolata calls them, in a live fixture kitchen, with each
// earlier cook stood in for by its records, its station repository made by stationMake and a real process group that
// SIGKILL stops. It misses the cook's own launcher and pane: no pane opens here, so each admitted launch is undone
// after its receipt.

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// A live kitchen with room for two cooks, holding one admitted card per key, each owning src/greet.ts.
func launchKitchen(t *testing.T, keys ...string) (*stcKitchen, []stcCardReply) {
	t.Helper()
	// No cook pane may open in the Play Pen this test runs beside.
	t.Setenv("PLAY_PEN_MCP", "")
	k := newSTCKitchen(t, true, "open", "publish")
	k.f.config("trail = \".plans/trail\"\n\n[team]\ncook_limit = 2\npark_minutes = 5\n")
	var cards []map[string]any
	for _, key := range keys {
		cards = append(cards, stcGreet(key))
	}
	published := k.published(cards...)
	for i, card := range published {
		if r := k.admit(fmt.Sprintf("admit-%d", i), card); r.Status != "done" {
			t.Fatalf("admit %s: %s", card.ID, r.raw)
		}
	}
	b, _ := bindingRead(k.f.place.code)
	if r := k.f.run(k.f.place.kitchenSwitch(b, "on"), "kitchen on", "on-1", map[string]string{"state": "on"}); r.Status != "done" {
		t.Fatalf("kitchen on: %+v", r)
	}
	return k, published
}

// A running cook on card's one slice: its station made from main, its launch confirmed under a live process group,
// and the card's paths reserved. SIGKILL of the answered process stops it.
func runningCook(t *testing.T, k *stcKitchen, card string) (*exec.Cmd, string) {
	t.Helper()
	code, ctx := k.f.place.code, k.f.place.ctx
	held := exec.Command("/bin/sleep", "60")
	held.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := held.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { held.Process.Kill(); held.Wait() })
	b, _ := bindingRead(code)
	pid, start := held.Process.Pid, procStart(held.Process.Pid)
	l := launchRecord{Allocation: "a0000000-0000-0000-0000-000000000001", Operation: operationKey(b.Binding.Kitchen, "chiperus", "open-"+card),
		Kitchen: b.Binding.Kitchen, Card: card, Slice: card, Holder: "cook-" + card, Station: stationPath(code, card),
		Base: strings.TrimSpace(chefTestGit(t, "-C", code.Root, "rev-parse", "HEAD")), Brief: "Greet.\n", Check: launchCheck{ID: "greeting"},
		Paths: []string{"src/greet.ts"}, State: "confirmed", History: []launchStep{{"confirmed", nowText()}},
		Identity: &launchIdentity{Boot: bootSession(), LauncherPID: pid, LauncherStart: start, PGID: pid, WatcherStart: start}}
	if _, err := stationMake(ctx, code, l, b.Binding.IntegrationRef); err != nil {
		t.Fatal(err)
	}
	st := stationRecord{Slice: card, Card: card, Path: l.Station, Base: l.Base, Branch: "refs/heads/slice/" + card, Holder: l.Holder, Allocation: l.Allocation, State: "live"}
	res := reservations{Slices: map[string]reservation{card: {card, l.Paths, l.Allocation}}}
	for file, value := range map[string]any{launchFile(code, l.Allocation): l, stationFile(code, card): st, reservationsFile(code): res} {
		if err := recordCommit(code, "fixture", 0, file, value); err != nil {
			t.Fatal(err)
		}
	}
	return held, l.Station
}

func stopCook(held *exec.Cmd) {
	held.Process.Signal(syscall.SIGKILL)
	held.Wait()
}

func (k *stcKitchen) open(op, card string) stcReply {
	return k.call("open_cook", op, map[string]any{"operation": op, "card": card, "version": k.card(card).Version, "slice": card,
		"title": "Greet", "brief": "Greet.", "check": "greeting", "holder": "cook-" + card})
}

func (k *stcKitchen) resume(op, slice string) stcReply {
	return k.call("resume_cook", op, map[string]any{"operation": op, "slice": slice, "holder": "cook-" + slice, "reason": "resume"})
}

// R-JSTK-47: a launch needing a path an archived card's stopped slice holds is admitted once that slice's station is
// removed, its slice branch and commits kept in the main checkout. While the card is not archived, or its cook runs,
// the launch is refused as before.
func TestArchivedSliceGivesItsPathsBackToALaunch(t *testing.T) {
	k, cards := launchKitchen(t, "old", "new")
	old, next := cards[0].ID, cards[1].ID
	code, ctx := k.f.place.code, k.f.place.ctx
	held, station := runningCook(t, k, old)
	greet := filepath.Join(station, "src/greet.ts")
	if err := os.MkdirAll(filepath.Dir(greet), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(greet, []byte("export const greet = () => \"hello\";\n"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"add", "-A"}, {"-c", "user.name=cook", "-c", "user.email=cook@example.com", "commit", "-qm", "greet"}} {
		if _, err := stationRun(ctx, station, args...); err != nil {
			t.Fatal(err)
		}
	}
	work, err := stationRun(ctx, station, "rev-parse", "HEAD")
	if err != nil {
		t.Fatal(err)
	}

	if r := k.open("open-1", next); r.Code != "reserved" {
		t.Fatalf("with %s not archived, open_cook answered %s, want refused reserved", old, r.raw)
	}
	if r := k.call("card_edit", "archive-1", map[string]any{"operation": "archive-1", "card": old, "version": k.card(old).Version, "action": "archive", "value": "archive"}); r.Status != "done" {
		t.Fatalf("archive %s: %s", old, r.raw)
	}
	if r := k.open("open-2", next); r.Code != "reserved" || !stationExists(station) {
		t.Fatalf("with %s's cook running, open_cook answered %s, want refused reserved with its station kept", old, r.raw)
	}
	stopCook(held)
	r := k.open("open-3", next)
	kept, err := initLandingRefRead(ctx, code, "rev-parse", "--verify", "-q", "refs/heads/slice/"+old)
	if r.Status != "accepted" || stationExists(station) || strings.TrimSpace(kept) != work {
		t.Fatalf("open_cook answered %s, station kept %v, slice/%s at %q (%v); want accepted, the station removed and the branch at %s",
			r.raw, stationExists(station), old, kept, err, work)
	}
}

// A dirty station whose files were cleaned after its cook stopped is resumed: resume_cook reconciles it again first.
func TestResumeReconcilesACleanedDirtyStation(t *testing.T) {
	k, cards := launchKitchen(t, "greet")
	card := cards[0].ID
	held, station := runningCook(t, k, card)
	notes := filepath.Join(station, "notes.txt")
	if err := os.WriteFile(notes, []byte("half done\n"), 0600); err != nil {
		t.Fatal(err)
	}
	stopCook(held)
	if r := k.resume("resume-1", card); r.Code != "not-resumable" || !strings.Contains(r.Reason, "dirty") {
		t.Fatalf("with uncommitted files, resume_cook answered %s, want refused as dirty", r.raw)
	}
	if err := os.Remove(notes); err != nil {
		t.Fatal(err)
	}
	if r := k.resume("resume-2", card); r.Status != "accepted" {
		t.Fatalf("once cleaned, resume_cook answered %s, want accepted", r.raw)
	}
}
