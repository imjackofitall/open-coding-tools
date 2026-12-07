package main

// What every older route reads of a kitchen's binding: its state. The binding record is .git/jstack/binding.json in
// the code checkout's Git common folder, so a station reads its main checkout's record. Only a live binding makes a
// kitchen bound. A switching binding also stops every writer of the old source, the in-repo board, and a revoked one
// refuses every route but the chef's reads.
//
// Every writer of the old source holds the old source lock shared, from its binding check until its commit is done.
// The cutover's fence takes it alone, so the fence waits for every writer already past its check, and no new one starts.
//
// This file is shared by source link with the executive chef's go-core.

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

const (
	bindingPending   = "pending"
	bindingSwitching = "switching"
	bindingLive      = "live"
	bindingRevoked   = "revoked"
)

func bindingRecordPath(common string) string { return filepath.Join(common, "jstack", "binding.json") }

// The binding's state, or "" when the checkout has no binding.
func bindingStateAt(common string) (string, error) {
	data, err := os.ReadFile(bindingRecordPath(common))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	var record struct {
		State string `json:"state"`
	}
	if err := json.Unmarshal(data, &record); err != nil {
		return "", err
	}
	switch record.State {
	case bindingPending, bindingSwitching, bindingLive, bindingRevoked:
		return record.State, nil
	}
	return "", fmt.Errorf("unknown binding state %q", record.State)
}

// Refuses an older route that a bound kitchen replaced. replacement names the managed route and the level that
// brings it. An unreadable binding refuses too, since jstack cannot tell the kitchen is not bound.
func legacyRouteRefusal(common, route, replacement string) error {
	state, err := bindingStateAt(common)
	switch {
	case err != nil:
		return refuse("binding-unreadable", route+" cannot tell whether this kitchen is bound: "+err.Error(),
			"Repair or remove .git/jstack/binding.json in the kitchen's main checkout with jstack binding commands.")
	case state == bindingLive:
		return refuse("bound", route+" is refused in a bound kitchen. "+replacement, replacement)
	case state == bindingRevoked:
		return refuse("revoked", route+" is refused: this kitchen's binding is revoked, so only the chef's reads run",
			"Sign a new binding with jstack binding sign.")
	}
	return nil
}

// Takes the old source lock shared for an older writer of the in-repo board, and checks the binding still lets it
// write there. The release function lets the lock go once the writer's commit is done.
func oldSourceHold(common, route string) (func(), error) {
	dir := filepath.Join(common, "jstack")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "old-source.lock"), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_SH); err != nil {
		lock.Close()
		return nil, err
	}
	release := func() { lock.Close() }
	state, err := bindingStateAt(common)
	if err == nil && state == bindingSwitching {
		err = refuse("cutover", route+" is refused: this kitchen's board is being cut over to its bound plans, and the old board is fenced",
			"Finish the cutover with jstack plans cutover, then write through the bound plans.")
	} else if err == nil {
		err = legacyRouteRefusal(common, route, "Write the bound plans with jstack plans write, or the kitchen display, from jstack level 1.")
	}
	if err != nil {
		release()
		return nil, err
	}
	return release, nil
}
