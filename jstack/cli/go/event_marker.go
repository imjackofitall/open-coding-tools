package main

// The event log's pending marker, its epoch reset and its wake notice, on top of the log's core in event_log.go
// (specifications/jstack/architecture.md, "The event log", and api-contract.md, "What durable means").
//
// An operation passes each point of no return holding the event log lock. Just before, it makes the marker durable,
// naming the operation, the effect's step, the time, the evidence that tells whether the effect happened, and the
// effect's events. Just after, it appends those events and removes the marker. Every holder of the lock first drains
// the marker: if the effect happened, it appends each of its events the log does not already hold, matched by
// operation and step, then removes it. So at most one commit can be waiting for its events, and it is appended before
// any later one.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"time"
)

// What a point of no return leaves behind, so a drain can tell whether the effect happened.
type eventEvidence struct {
	// "file": Target holds content whose SHA-256 is After, or is absent when After is empty.
	// "commit": the checkout at Target has ref Name at After or a descendant of it.
	// "config": the checkout at Target has Git config Name set to After, or unset when After is empty.
	Kind   string `json:"kind"`
	Target string `json:"target"`
	Name   string `json:"name,omitempty"`
	After  string `json:"after"`
}

type eventMarker struct {
	Operation string        `json:"operation"`
	Step      int           `json:"step"`
	Time      string        `json:"time"`
	Evidence  eventEvidence `json:"evidence"`
	Events    []event       `json:"events"`
}

const eventMarkerName = "pending"

// The owner account folder the wake notice is written under. Tests point it at a temporary folder.
var eventAccount = func() (string, error) {
	u, err := user.Current()
	if err != nil {
		return "", err
	}
	return filepath.Join(u.HomeDir, initLocalHome), nil
}

func fileDigest(path string) (string, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]), nil
}

func eventHappened(ev eventEvidence) (bool, error) {
	ctx, stop := context.WithTimeout(context.Background(), 30*time.Second)
	defer stop()
	switch ev.Kind {
	case "file":
		got, err := fileDigest(ev.Target)
		return got == ev.After, err
	case "commit":
		c, err := initIdentity(ev.Target)
		if err != nil {
			return false, err
		}
		tip, err := initLandingRefRead(ctx, c, "rev-parse", "--verify", "-q", ev.Name)
		if err != nil {
			return false, nil
		}
		err = initLandingRefGit(ctx, c, "merge-base", "--is-ancestor", ev.After, tip[:len(tip)-1]).Run()
		if initLandingRefExitOne(err) {
			return false, nil
		}
		return err == nil, err
	case "config":
		c, err := initIdentity(ev.Target)
		if err != nil {
			return false, err
		}
		got, err := initLandingRefRead(ctx, c, "config", "--local", "--get", ev.Name)
		if initLandingRefExitOne(err) {
			return ev.After == "", nil
		}
		return err == nil && got == ev.After+"\n", err
	}
	return false, fmt.Errorf("unknown evidence kind %q", ev.Kind)
}

// Passes one point of no return: the marker, the effect, its events, the marker's removal, each durable before the
// next. An effect that fails without happening leaves the log as it was. One whose outcome is unknown leaves the
// marker for the next holder of the lock to settle.
func eventPass(l *eventLog, m eventMarker, effect func() error) error {
	for i := range m.Events {
		m.Events[i].Operation, m.Events[i].Step, m.Events[i].Time = m.Operation, m.Step, m.Time
	}
	if err := durableWrite(l.Dir, eventMarkerName, m, false); err != nil {
		return err
	}
	crashPoint("event-marker")
	if err := effect(); err != nil {
		if happened, herr := eventHappened(m.Evidence); herr != nil || happened {
			return errors.Join(err, herr)
		}
		return errors.Join(err, eventClearMarker(l))
	}
	crashPoint("event-effect")
	if err := eventAppendLocked(l, m.Events); err != nil {
		return err
	}
	crashPoint("event-append")
	return eventClearMarker(l)
}

func eventClearMarker(l *eventLog) error {
	err := os.Remove(filepath.Join(l.Dir, eventMarkerName))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return syncDir(l.Dir)
}

// Run by every holder of the lock before anything else: finishes a reset that stopped partway, settles the pending
// marker, and rebuilds the wake notice from the log.
func eventDrain(l *eventLog, code initCheckout) error {
	archived := filepath.Join(l.Dir, "log-"+l.Epoch+".jsonl")
	if _, err := os.Stat(archived); err == nil && l.Seq == 0 {
		if err := eventNewEpoch(l); err != nil {
			return err
		}
	}
	data, err := os.ReadFile(filepath.Join(l.Dir, eventMarkerName))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err == nil {
		var m eventMarker
		if err := json.Unmarshal(data, &m); err != nil {
			return fmt.Errorf("the event log's pending marker is unreadable: %w", err)
		}
		happened, err := eventHappened(m.Evidence)
		if err != nil {
			return err
		}
		if happened {
			// A ref move found made may not have been synced before the stop: sync it, as its effect would have, before
			// its events become durable.
			if m.Evidence.Kind == "commit" {
				c, err := initIdentity(m.Evidence.Target)
				if err == nil {
					err = syncLandingRef(c, m.Evidence.Name)
				}
				if err != nil {
					return err
				}
			}
			_, logged, err := eventReadLocked(l)
			if err != nil {
				return err
			}
			var missing []event
			for _, e := range m.Events {
				if !eventHolds(logged, e) {
					missing = append(missing, e)
				}
			}
			if err := eventAppendLocked(l, missing); err != nil {
				return err
			}
		}
		if err := eventClearMarker(l); err != nil {
			return err
		}
	}
	l.Notice = eventNoticePath(code)
	eventNoticeWrite(l)
	return nil
}

// Whether the log holds e, by its operation, step, kind and subject.
func eventHolds(logged []event, e event) bool {
	for _, x := range logged {
		if x.Operation == e.Operation && x.Step == e.Step && x.Kind == e.Kind && x.Subject == e.Subject {
			return true
		}
	}
	return false
}

// Every event of the current epoch, read while holding the lock.
func eventReadLocked(l *eventLog) (string, []event, error) {
	events, err := eventLines(filepath.Join(l.Dir, "log.jsonl"))
	return l.Epoch, events, err
}

// Every whole line of one log file, as events.
func eventLines(file string) ([]event, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	var events []event
	for len(data) > 0 {
		end := bytes.IndexByte(data, '\n')
		if end < 0 {
			break
		}
		var e event
		if err := json.Unmarshal(data[:end], &e); err != nil {
			return nil, err
		}
		events, data = append(events, e), data[end+1:]
	}
	return events, nil
}

// The events of one operation, in the current epoch and every epoch a reset set aside, so a receipt finished after
// a reset still names the events its commit appended. Called holding the lock.
func eventsOf(l *eventLog, operation string) ([]event, error) {
	files, err := filepath.Glob(filepath.Join(l.Dir, "log-*.jsonl"))
	if err != nil {
		return nil, err
	}
	var mine []event
	for _, file := range append(files, filepath.Join(l.Dir, "log.jsonl")) {
		events, err := eventLines(file)
		if err != nil {
			return nil, err
		}
		for _, e := range events {
			if e.Operation == operation {
				mine = append(mine, e)
			}
		}
	}
	return mine, nil
}

// Resets the log: its events are kept aside as log-<old epoch>.jsonl, and a new epoch starts at sequence 1. Called
// holding the lock, after the drain. A reset that stops after the first step is finished by the next drain.
func eventReset(l *eventLog) error {
	if err := os.Rename(filepath.Join(l.Dir, "log.jsonl"), filepath.Join(l.Dir, "log-"+l.Epoch+".jsonl")); err != nil {
		return err
	}
	if err := syncDir(l.Dir); err != nil {
		return err
	}
	crashPoint("reset-archived")
	return eventNewEpoch(l)
}

// The epoch after old. It follows from old alone, so the reset operation and a drain finishing it agree.
func eventNextEpoch(old string) string {
	sum := sha256.Sum256([]byte("jstack-epoch\x00" + old))
	return hex.EncodeToString(sum[:16])
}

func eventNewEpoch(l *eventLog) error {
	epoch := eventNextEpoch(l.Epoch)
	if err := eventWriteEpoch(l.Dir, epoch); err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(l.Dir, "log.jsonl"), os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0600)
	if err != nil {
		return err
	}
	if err := errors.Join(fullSync(f), f.Close(), syncDir(l.Dir)); err != nil {
		return err
	}
	l.Epoch, l.Seq = epoch, 0
	eventNoticeWrite(l)
	return nil
}

// The wake notice's path in the owner account, kitchens/<kitchen ID>/notice, or "" when the kitchen has no binding
// to name it. The binding is read without checking its signatures: the notice authorises nothing.
func eventNoticePath(code initCheckout) string {
	data, err := os.ReadFile(bindingRecordPath(code.Common))
	if err != nil {
		return ""
	}
	var b bindingFile
	account, aerr := eventAccount()
	if json.Unmarshal(data, &b) != nil || b.Binding.Kitchen == "" || aerr != nil {
		return ""
	}
	return filepath.Join(account, "kitchens", b.Binding.Kitchen, "notice")
}

// Rewrites the wake notice with the log's epoch and last sequence number. It is not synced: it only wakes a reader,
// and is rebuilt from the log on start.
func eventNoticeWrite(l *eventLog) {
	if l.Notice == "" {
		return
	}
	dir := filepath.Dir(l.Notice)
	if os.MkdirAll(dir, 0700) != nil {
		return
	}
	data, _ := json.Marshal(map[string]any{"epoch": l.Epoch, "seq": l.Seq})
	tmp, err := os.CreateTemp(dir, ".notice-*")
	if err != nil {
		return
	}
	_, err = tmp.Write(data)
	if errors.Join(err, tmp.Close()) != nil || os.Rename(tmp.Name(), l.Notice) != nil {
		os.Remove(tmp.Name())
	}
}
