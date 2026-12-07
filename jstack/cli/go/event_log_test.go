package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func eventFixture(t *testing.T) initCheckout {
	common := filepath.Join(t.TempDir(), ".git")
	if err := os.Mkdir(common, 0700); err != nil {
		t.Fatal(err)
	}
	return initCheckout{Root: filepath.Dir(common), Common: common, Worktree: filepath.Dir(common)}
}

func eventAppend(t *testing.T, code initCheckout, events ...event) {
	t.Helper()
	log, err := eventLockOpen(code)
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	if err := eventAppendLocked(log, events); err != nil {
		t.Fatal(err)
	}
}

func TestEventLogReadsAfterItsPlaceInOneEpochAndNamesANewEpoch(t *testing.T) {
	code := eventFixture(t)
	epoch, events, err := eventRead(code, "", 0, 0)
	if err != nil || epoch != "" || len(events) != 0 {
		t.Fatalf("a kitchen with no log reads %q %v %v", epoch, events, err)
	}
	card := func(op string, step int) event {
		return event{Time: "2026-12-07T00:00:00Z", Operation: op, Kind: "card", Subject: "PIL-1", Outcome: "changed", Step: step, Final: true}
	}
	eventAppend(t, code, card("k/chef/a", 1), card("k/chef/b", 1))
	eventAppend(t, code, card("k/chef/c", 1))
	epoch, events, err = eventRead(code, "", 0, 0)
	if err != nil || len(epoch) != 32 || len(events) != 3 || events[2].Seq != 3 || events[2].Operation != "k/chef/c" || events[0].Epoch != epoch {
		t.Fatalf("read %q %+v %v", epoch, events, err)
	}
	if _, events, _ = eventRead(code, epoch, 1, 1); len(events) != 1 || events[0].Seq != 2 {
		t.Fatalf("after 1, limit 1, read %+v", events)
	}
	if place, seq, err := eventPlace(code); place != epoch || seq != 3 || err != nil {
		t.Fatalf("place %q %d %v", place, seq, err)
	}

	// A line only partly written is not an event: a reader skips it and the next holder of the lock drops it.
	f, err := os.OpenFile(filepath.Join(eventDir(code), "log.jsonl"), os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		t.Fatal(err)
	}
	f.WriteString(`{"seq":4,"epoch":"`)
	f.Close()
	eventAppend(t, code, card("k/chef/d", 1))
	if _, events, err = eventRead(code, epoch, 3, 0); err != nil || len(events) != 1 || events[0].Seq != 4 || events[0].Operation != "k/chef/d" {
		t.Fatalf("after a partial line, read %+v %v", events, err)
	}

	if err := eventWriteEpoch(eventDir(code), "0123456789abcdef0123456789abcdef"); err != nil {
		t.Fatal(err)
	}
	os.Remove(filepath.Join(eventDir(code), "log.jsonl"))
	_, _, err = eventRead(code, epoch, 4, 0)
	var changed eventEpochChanged
	if !errors.As(err, &changed) || changed.Epoch != "0123456789abcdef0123456789abcdef" {
		t.Fatalf("an old epoch reads %v", err)
	}
}

func TestOperationRecordFirstCreateHasExactlyOneWinner(t *testing.T) {
	dir := t.TempDir()
	key := operationKey("pilot.0123456789abcdef", "chiperus", "op-1")
	now := time.Now()
	for round := range 20 {
		id := key + string(rune('a'+round))
		var wins sync.WaitGroup
		won := make(chan string, 2)
		for _, route := range []string{"fence", "trail_append"} {
			wins.Add(1)
			go func() {
				defer wins.Done()
				ok, err := opCreate(dir, opRecord{ID: id, Route: route, Request: json.RawMessage(`{}`), Claim: opClaimNow(now)})
				if err != nil {
					t.Error(err)
				}
				if ok {
					won <- route
				}
			}()
		}
		wins.Wait()
		close(won)
		winners := 0
		for route := range won {
			winners++
			record, err := opRead(dir, id)
			if err != nil || record.Route != route {
				t.Fatalf("the record holds %+v, not the winner %s: %v", record, route, err)
			}
		}
		if winners != 1 {
			t.Fatalf("round %d had %d winners", round, winners)
		}
	}
	if record, _ := opRead(dir, key+"a"); opReplay(record, "x", now) != opFenced && opReplay(record, "x", now) != opConflict {
		t.Fatalf("a repeat finds %v", opReplay(record, "x", now))
	}
}
