package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A kitchen whose binding names it, so the wake notice has a place in a temporary owner account.
func eventTestKitchen(t *testing.T) (initCheckout, string) {
	t.Helper()
	code, _ := chefTestKitchen(t)
	account := t.TempDir()
	was := eventAccount
	eventAccount = func() (string, error) { return account, nil }
	t.Cleanup(func() { eventAccount = was })
	record, _ := json.Marshal(map[string]any{"state": "pending", "binding": map[string]string{"kitchen": "demo.0123456789abcdef"}})
	if err := os.WriteFile(bindingRecordPath(code.Common), record, 0600); err != nil {
		t.Fatal(err)
	}
	return code, filepath.Join(account, "kitchens", "demo.0123456789abcdef", "notice")
}

func digestOf(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

func eventTestMarker(target string) eventMarker {
	return eventMarker{Operation: "k/chef/op-1", Step: 1, Time: "2026-12-07T10:00:00Z",
		Evidence: eventEvidence{Kind: "file", Target: target, After: digestOf("after")},
		Events:   []event{{Operation: "k/chef/op-1", Step: 1, Time: "2026-12-07T10:00:00Z", Kind: "kitchen", Subject: "demo", Outcome: "revoked", Final: true}}}
}

func eventTestAll(t *testing.T, code initCheckout) []event {
	t.Helper()
	_, events, err := eventRead(code, "", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	return events
}

// What a holder of the event log is handed: the kitchen, the owner account its notice lives in, and the record its
// effect writes. Reset runs a reset instead of a point of no return.
type eventTestProcessInput struct {
	Code, Account, Target string
	Reset                 bool
}

// A holder of the event log in a process of its own: one point of no return, or one reset, killed by SIGKILL at
// JSTACK_CRASH_AT.
func TestEventMarkerProcess(t *testing.T) {
	var in eventTestProcessInput
	if !crashInput(t, &in) {
		t.Skip("run by the event log kill tests")
	}
	eventAccount = func() (string, error) { return in.Account, nil }
	log, err := eventLockOpen(initIdentityTestGet(t, in.Code))
	if err != nil {
		t.Fatal(err)
	}
	if in.Reset {
		err = eventReset(log)
	} else {
		err = eventPass(log, eventTestMarker(in.Target), func() error { return os.WriteFile(in.Target, []byte("after"), 0600) })
	}
	t.Fatalf("the holder outlived its crash point: %v", err)
}

// Kills a holder of code's event log by SIGKILL at point. notice is the kitchen's wake notice, inside the owner
// account at kitchens/<kitchen>/notice.
func eventTestKill(t *testing.T, code initCheckout, notice, target, point string, reset bool) {
	t.Helper()
	account := filepath.Dir(filepath.Dir(filepath.Dir(notice)))
	crashProcess(t, "TestEventMarkerProcess", point, eventTestProcessInput{code.Root, account, target, reset}, nil)
}

// R-JSTK-3: a holder killed by SIGKILL at each step of a point of no return leaves the log holding the effect's event
// exactly once before any later event, and nothing for an effect that never happened.
func TestEventMarkerDrain(t *testing.T) {
	kills := map[string]struct {
		point string
		torn  bool
		want  int
	}{
		"before the effect":                       {point: "event-marker", want: 0},
		"after the effect, before its event":      {point: "event-effect", want: 1},
		"after the effect, with a torn last line": {point: "event-effect", torn: true, want: 1},
		"after appending, before clearing":        {point: "event-append", want: 1},
	}
	for name, kill := range kills {
		t.Run(name, func(t *testing.T) {
			code, notice := eventTestKitchen(t)
			target := filepath.Join(t.TempDir(), "record")
			m := eventTestMarker(target)
			eventTestKill(t, code, notice, target, kill.point, false)
			if kill.torn {
				// A torn last line as well, written here by hand: the drain drops it and still adds the effect's event once.
				f, _ := os.OpenFile(filepath.Join(eventDir(code), "log.jsonl"), os.O_APPEND|os.O_WRONLY, 0600)
				f.WriteString(`{"seq":1,"epoch":"`)
				f.Close()
			}

			// The next holder, in this process, drains first, then appends a later event.
			log, err := eventLockOpen(code)
			if err != nil {
				t.Fatal(err)
			}
			later := []event{{Operation: "k/chef/op-2", Step: 1, Time: "2026-12-07T10:00:01Z", Kind: "card", Subject: "X-1", Outcome: "done"}}
			if err := eventAppendLocked(log, later); err != nil {
				t.Fatal(err)
			}
			log.Close()
			events := eventTestAll(t, code)
			if len(events) != kill.want+1 {
				t.Fatalf("log holds %+v, want %d of op-1 then op-2", events, kill.want)
			}
			for i, e := range events {
				if e.Seq != uint64(i+1) {
					t.Fatalf("event %d has seq %d", i, e.Seq)
				}
			}
			if kill.want == 1 && (events[0].Operation != "k/chef/op-1" || events[0].Time != m.Time || events[0].Step != 1) {
				t.Fatalf("the committed effect's event is %+v, want op-1 step 1 at the marker's time", events[0])
			}
			if _, err := os.Stat(filepath.Join(eventDir(code), eventMarkerName)); !os.IsNotExist(err) {
				t.Fatal("the drain left the marker in place")
			}
		})
	}
}

func TestEventPassAndNotice(t *testing.T) {
	code, notice := eventTestKitchen(t)
	target := filepath.Join(t.TempDir(), "record")
	log, err := eventLockOpen(code)
	if err != nil {
		t.Fatal(err)
	}
	if err := eventPass(log, eventTestMarker(target), func() error { return os.WriteFile(target, []byte("after"), 0600) }); err != nil {
		t.Fatal(err)
	}
	// A failed effect that did not happen leaves no marker and no event.
	failed := eventTestMarker(filepath.Join(t.TempDir(), "never"))
	failed.Operation = "k/chef/op-3"
	if err := eventPass(log, failed, func() error { return os.ErrPermission }); err == nil {
		t.Fatal("a failed effect reported success")
	}
	log.Close()
	if events := eventTestAll(t, code); len(events) != 1 || events[0].Seq != 1 {
		t.Fatalf("log holds %+v, want only the passed effect's event", events)
	}
	var place struct {
		Epoch string `json:"epoch"`
		Seq   uint64 `json:"seq"`
	}
	data, err := os.ReadFile(notice)
	if err != nil || json.Unmarshal(data, &place) != nil || place.Seq != 1 || place.Epoch == "" {
		t.Fatalf("wake notice = %s, %v; want the epoch and seq 1", data, err)
	}

	// A notice lost or stale is rebuilt from the log at the next start.
	os.WriteFile(notice, []byte(`{"epoch":"old","seq":99}`), 0600)
	log, _ = eventLockOpen(code)
	log.Close()
	if data, _ := os.ReadFile(notice); !strings.Contains(string(data), `"seq":1`) || !strings.Contains(string(data), place.Epoch) {
		t.Fatalf("notice after start = %s, want it rebuilt from the log", data)
	}
}

func TestEventReset(t *testing.T) {
	code, notice := eventTestKitchen(t)
	log, _ := eventLockOpen(code)
	eventAppendLocked(log, []event{{Operation: "a", Step: 1, Kind: "card"}})
	old := log.Epoch
	if err := eventReset(log); err != nil {
		t.Fatal(err)
	}
	eventAppendLocked(log, []event{{Operation: "b", Step: 1, Kind: "card"}})
	log.Close()
	epoch, events, err := eventRead(code, old, 0, 0)
	if _, changed := err.(eventEpochChanged); !changed || epoch == old {
		t.Fatalf("reading the old epoch gave %v, want epoch-changed", err)
	}
	if _, events, _ = eventRead(code, "", 0, 0); len(events) != 1 || events[0].Seq != 1 || events[0].Operation != "b" {
		t.Fatalf("new epoch holds %+v, want b at seq 1", events)
	}
	if _, err := os.Stat(filepath.Join(eventDir(code), "log-"+old+".jsonl")); err != nil {
		t.Fatal("the old epoch's events were not kept aside")
	}
	if data, _ := os.ReadFile(notice); !strings.Contains(string(data), epoch) {
		t.Fatalf("notice %s does not name the new epoch", data)
	}

	// A holder killed by SIGKILL after a reset set the log aside: the next holder finishes the reset, in a new epoch.
	log, _ = eventLockOpen(code)
	current := log.Epoch
	log.Close()
	eventTestKill(t, code, notice, "", "reset-archived", true)
	if _, err := os.Stat(filepath.Join(eventDir(code), "log-"+current+".jsonl")); err != nil {
		t.Fatalf("the killed reset did not set the log aside: %v", err)
	}
	log, err = eventLockOpen(code)
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	if log.Epoch == current || log.Seq != 0 {
		t.Fatalf("after a killed reset the log is epoch %s seq %d, want a new epoch from 0", log.Epoch, log.Seq)
	}
}
