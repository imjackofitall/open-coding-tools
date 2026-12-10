package main

// The broker's own card writes (specifications/jstack/plans.md, "The Plans writer"): the card a launch takes at its
// commit point, a cook's claim, suggest and log over its card channel, and Chiperus's card edits. Each is one commit
// on the plans branch, made with the card library's rules acting as the writer's actor, and named by its operation
// and step in its trailers, so a repeat or a recovery finds the commit instead of writing it twice.

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// The commit on ref whose trailers name op and step, or "".
func plansFindCommit(ctx context.Context, plans initCheckout, ref, op string, step int) (string, error) {
	out, err := initLandingRefRead(ctx, plans, "log", "-F", "--grep", "Plans-Operation: "+op,
		"--format=%H%x00%(trailers:key=Plans-Operation,valueonly,separator=%x2C)%x00%(trailers:key=Plans-Step,valueonly,separator=%x2C)%x1e", ref)
	if err != nil {
		return "", err
	}
	for _, entry := range strings.Split(out, "\x1e") {
		parts := strings.Split(strings.TrimSpace(entry), "\x00")
		if len(parts) == 3 && strings.TrimSpace(parts[1]) == op && strings.TrimSpace(parts[2]) == strconv.Itoa(step) {
			return parts[0], nil
		}
	}
	return "", nil
}

// The path and version of a card at tip.
func plansCardAt(ctx context.Context, plans initCheckout, namespace, tip, card string) (string, string, error) {
	listed, err := initLandingRefRead(ctx, plans, "ls-tree", "-r", tip, "--", ".plans/"+namespace)
	if err != nil {
		return "", "", err
	}
	for _, line := range strings.Split(strings.TrimSpace(listed), "\n") {
		meta, name, _ := strings.Cut(line, "\t")
		if fields := strings.Fields(meta); len(fields) == 3 && strings.HasSuffix(name, "/cards/"+card+".md") {
			return name, fields[2], nil
		}
	}
	return "", "", refuse("no-card", card+" is not a card in this kitchen's plans", "Read the board again.")
}

// One card write as actor, at version, or at the card's current version when version is empty. It answers the commit
// that holds it.
func plansBrokerWrite(ctx context.Context, host initHost, code initCheckout, b *bindingFile, op string, step int, actor, by, card, version string, actions []any, at time.Time) (string, error) {
	return plansBrokerCommit(ctx, host, code, b, op, step, actor, by, at, func(w plansWriter, plans initCheckout, tip string) ([]plansFile, error) {
		if version == "" {
			var err error
			if _, version, err = plansCardAt(ctx, plans, b.Binding.Namespace, tip, card); err != nil {
				return nil, err
			}
		}
		request, _ := json.Marshal(map[string]any{"mutations": []any{map[string]any{"kind": "card", "card": card, "version": version, "by": by, "actions": actions}}})
		return w.cards(chefEnvelopeSigned{Operation: op, Request: request, Time: at.Unix()}, plans, b, tip)
	})
}

// One broker commit of the files build works out at the tip, with the card rules acting as actor, under the plans
// lock. A repeat finds the commit by op and step instead of writing it twice. It answers the commit that holds the
// files, or the tip when build has nothing to write.
func plansBrokerCommit(ctx context.Context, host initHost, code initCheckout, b *bindingFile, op string, step int, actor, by string, at time.Time,
	build func(w plansWriter, plans initCheckout, tip string) ([]plansFile, error)) (string, error) {
	plans, err := initIdentity(b.Binding.PlansRoot)
	if err != nil || plans.Root != b.Binding.PlansRoot || codeIdentity(plans) != b.Binding.PlansIdentity {
		return "", refuse("bad-plans", "The bound plans checkout is not the one the binding names", "Restore the plans checkout, or sign a new binding.")
	}
	ref := b.Binding.PlansBranch
	lock, err := initCheckoutLock(plans, syscall.LOCK_EX)
	if err != nil {
		return "", err
	}
	defer lock.Close()
	journal, err := initOpenProjectPublishJournal(ctx, host, plans, ref)
	if err != nil {
		return "", err
	}
	defer journal.Close()
	if done, err := plansFindCommit(ctx, plans, ref, op, step); err != nil || done != "" {
		return done, err
	}
	tip, err := initLandingRefRead(ctx, plans, "rev-parse", "--verify", "-q", ref+"^{commit}")
	if err != nil {
		return "", refuse("bad-plans", "The plans branch "+ref+" has no commit", "Make the plans branch's first commit.")
	}
	tip = strings.TrimSpace(tip)
	if err := initPlansWriterCheck(ctx, journal, plans, ref, tip); err != nil {
		return "", asRefusal(err)
	}
	w := plansWriter{place: chefPlace{ctx, code, filepath.Dir(host.Grants), host}, host: host, apply: installedPlansApply(host), actor: actor}
	files, err := build(w, plans, tip)
	if err != nil {
		return "", err
	}
	if len(files) == 0 {
		return tip, nil
	}
	if err := plansCheckPaths(ctx, plans, b.Binding.Namespace, tip, files); err != nil {
		return "", err
	}
	var said []string
	for _, f := range files {
		said = append(said, f.Subject+" "+f.Outcome)
	}
	message := fmt.Sprintf("plans: %s\n\nPlans-Operation: %s\nPlans-Step: %d\nPlans-Namespace: %s\nPlans-Actor: %s %s\n",
		strings.Join(said, ", "), op, step, b.Binding.Namespace, actor, by)
	candidate, err := plansCommit(ctx, plans, tip, files, message, at)
	if err != nil {
		return "", err
	}
	var views []opEffect
	var events []event
	for _, f := range files {
		before, _ := initLandingRefRead(ctx, plans, "rev-parse", "--verify", "-q", tip+":"+f.Path)
		after, _ := initLandingRefRead(ctx, plans, "rev-parse", "--verify", "-q", candidate+":"+f.Path)
		views = append(views, opEffect{Kind: "view", Target: plans.Root + "#view#" + f.Path, Before: strings.TrimSpace(before), After: strings.TrimSpace(after)})
		events = append(events, event{Kind: f.Kind, Subject: f.Subject, Outcome: f.Outcome, Record: f.Path, Final: true})
	}
	p := w.commitEffects(plans, ref, journal, tip, candidate, views)
	log, err := eventLockOpen(code)
	if err != nil {
		return "", err
	}
	defer log.Close()
	commit := p.Effects[0]
	if err := eventPass(log, eventMarker{Operation: op, Step: step, Time: at.UTC().Format(time.RFC3339), Evidence: commit.Evidence, Events: events}, commit.Do); err != nil {
		return "", err
	}
	for _, eff := range p.Effects[1:] {
		if got, err := eff.State(); err == nil && got == eff.After {
			continue
		}
		if err := eff.Do(); err != nil {
			return candidate, err
		}
	}
	return candidate, nil
}
