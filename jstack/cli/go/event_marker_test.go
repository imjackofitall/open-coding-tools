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

// R-JSTK-3: a stop at each step of a point of no return leaves the log holding the effect's event exactly once
// before any later event, and nothing for an effect that never happened.
func TestEventMarkerDrain(t *testing.T) {
	stops := map[string]struct {
		effect, appendLine, partial bool
		want                        int
	}{
		"before the effect":                  {want: 0},
		"after the effect, before its event": {effect: true, want: 1},
		"partway through appending":          {effect: true, partial: true, want: 1},
		"after appending, before clearing":   {effect: true, appendLine: true, want: 1},
	}
	for name, stop := range stops {
		t.Run(name, func(t *testing.T) {
			code, _ := eventTestKitchen(t)
			target := filepath.Join(t.TempDir(), "record")
			m := eventTestMarker(target)
			log, err := eventLockOpen(code)
			if err != nil {
				t.Fatal(err)
			}
			if err := durableWrite(log.Dir, eventMarkerName, m, false); err != nil {
				t.Fatal(err)
			}
			if stop.effect {
				os.WriteFile(target, []byte("after"), 0600)
			}
			if stop.appendLine {
				eventAppendLocked(log, m.Events)
			}
			if stop.partial {
				f, _ := os.OpenFile(filepath.Join(log.Dir, "log.jsonl"), os.O_APPEND|os.O_WRONLY, 0600)
				f.WriteString(`{"seq":1,"epoch":"`)
				f.Close()
			}
			log.Close()

			// The next holder drains first, then appends a later event.
			log, err = eventLockOpen(code)
			if err != nil {
				t.Fatal(err)
			}
			later := []event{{Operation: "k/chef/op-2", Step: 1, Time: "2026-12-07T10:00:01Z", Kind: "card", Subject: "X-1", Outcome: "done"}}
			if err := eventAppendLocked(log, later); err != nil {
				t.Fatal(err)
			}
			log.Close()
			events := eventTestAll(t, code)
			if len(events) != stop.want+1 {
				t.Fatalf("log holds %+v, want %d of op-1 then op-2", events, stop.want)
			}
			for i, e := range events {
				if e.Seq != uint64(i+1) {
					t.Fatalf("event %d has seq %d", i, e.Seq)
				}
			}
			if stop.want == 1 && (events[0].Operation != "k/chef/op-1" || events[0].Time != m.Time || events[0].Step != 1) {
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

	// A reset that stopped after setting the log aside is finished by the next holder, in a new epoch.
	log, _ = eventLockOpen(code)
	current := log.Epoch
	os.Rename(filepath.Join(log.Dir, "log.jsonl"), filepath.Join(log.Dir, "log-"+current+".jsonl"))
	log.Close()
	log, err = eventLockOpen(code)
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	if log.Epoch == current || log.Seq != 0 {
		t.Fatalf("after an interrupted reset the log is epoch %s seq %d, want a new epoch from 0", log.Epoch, log.Seq)
	}
}
