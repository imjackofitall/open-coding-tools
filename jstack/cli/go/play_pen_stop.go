package main

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"time"
)

func playPenStopKey(kitchen, allocation string) string {
	return operationKey(kitchen, "jstack", "play-pen-stop-"+allocation)
}

// The installed host may ask a particular allocation to park, but only the launcher and recovery prove its stop.
func playPenStop(ctx context.Context, host initHost, code initCheckout, allocation string) error {
	unlock, err := cookSlotsLock(code)
	if err != nil {
		return err
	}
	defer unlock()
	if !initAllocationID.MatchString(allocation) {
		return errors.New("stop cook requires a full allocation ID")
	}
	l, found, err := launchRead(code, allocation)
	if err != nil {
		return fmt.Errorf("reading launch %s: %w", allocation, err)
	}
	if !found {
		return fmt.Errorf("no launch for allocation %s", allocation)
	}
	if l.Allocation != allocation || l.Kitchen == "" || (l.Role != "" && l.Role != "review") || (l.Role == "review") != (l.Review != nil) {
		return fmt.Errorf("invalid launch record for allocation %s", allocation)
	}
	switch l.State {
	case "stopped", "undone":
		return nil
	case "admitted", "prepared", "spawned", "started", "confirmed", "stopping":
	default:
		return fmt.Errorf("invalid launch state %q for allocation %s", l.State, allocation)
	}
	op := playPenStopKey(l.Kitchen, allocation)
	if l.Park != nil {
		if l.Park.Operation == op {
			return nil
		}
		return fmt.Errorf("allocation %s is already parking under another operation", allocation)
	}

	// A read-only reviewer has no work to save. Its normal launcher can stop it on the next watch tick.
	var wait time.Duration
	if l.Role != "review" {
		b, err := bindingRead(code)
		if err != nil {
			return err
		}
		if b == nil {
			return errors.New("cannot read the park deadline: the kitchen has no binding")
		}
		report, err := chefReadReport(ctx, chefCall{host: host, code: code, binding: b, account: filepath.Dir(host.Grants)})
		if err != nil {
			return err
		}
		if report.ParkMinutes == nil {
			return errors.New("set [team] park_minutes in kitchen.config before stopping a writing cook")
		}
		wait = time.Duration(*report.ParkMinutes) * time.Minute
	}
	l.Park = &launchPark{Operation: op, Deadline: time.Now().Add(wait).UTC().Format(time.RFC3339)}
	return recordCommit(code, op, 1, launchFile(code, allocation), &l)
}
