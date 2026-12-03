package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

var verificationCard = regexp.MustCompile(`^[A-Z][A-Z0-9]*-[1-9][0-9]*$`)

type integrationCheck struct{ ID, How, Command, Text string }

type verificationCheck struct {
	Command string `json:"command"`
	State   string `json:"state"`
	Detail  string `json:"detail,omitempty"`
}

type verificationRun struct {
	Card      string                       `json:"card"`
	Slice     string                       `json:"slice"`
	Commit    string                       `json:"commit"`
	Toolchain string                       `json:"toolchain"`
	Checks    map[string]verificationCheck `json:"checks"`
}

type integrationCardChecks struct {
	Status     string
	Archived   string
	Acceptance []integrationCheck
}

func readIntegrationCard(root, card string) (integrationCardChecks, string) {
	var shown struct{ Data integrationCardChecks }
	r := run(root, bunExecutable(), integrationScript(root), "card", "show", card, "--kitchen", root, "--json")
	if r.code != 0 {
		return shown.Data, strings.TrimSpace(integrationDefault(r.stderr, r.stdout))
	}
	decode(json.RawMessage(r.stdout), &shown)
	c := shown.Data
	all := c.Acceptance
	c.Acceptance = all[:0]
	for _, check := range all {
		if check.How == "command" {
			c.Acceptance = append(c.Acceptance, check)
		}
	}
	return c, ""
}

// A hand-in can run the card's checks without landing it. Only the same independent review that
// integrate accepts may start them, on a single up-to-date candidate bound to this card.
func verifyReview(args []string) int {
	if len(args) != 1 || !verificationCard.MatchString(args[0]) {
		fmt.Fprintln(os.Stderr, "usage: go-core verify-review CARD")
		return 2
	}
	cwd, err := os.Getwd()
	must(err)
	root, err := mainRoot(cwd)
	must(err)
	card := args[0]
	var candidate *stationInfo
	for _, s := range stationList(root, "") {
		bound := s.Card
		if bound == "" {
			bound = integrateCard(root, s.Slice)
		}
		if bound != card || !exists(filepath.Join(root, lanesDir, s.Slice, "review.md")) || !integrationAncestor(root, "main", s.Head) {
			continue
		}
		paths := integrationPaths(root, "main..."+s.Head)
		visible := len(overlaps(integrationSurfaces, paths)) != 0
		var lastLane string
		if integrationReview(root, integrationArgs{slice: s.Slice}, s, s.Head, "", paths, visible, &lastLane) != nil {
			continue
		}
		if candidate != nil {
			return 0
		}
		candidate = &s
	}
	if candidate == nil {
		return 0
	}
	shown, readErr := readIntegrationCard(root, card)
	if readErr != "" {
		integrationSay(readErr)
		return 2
	}
	if shown.Status != "review" || shown.Archived != "" {
		return 0
	}
	if e := runIntegrationChecks(root, candidate.Slice, card, candidate.Head, shown.Acceptance, false, func(check integrationCheck) result {
		return testAt(root, check.Command, candidate.Head)
	}); e != nil {
		integrationSay(e.Message)
		return 3
	}
	return 0
}

func verificationToolchain(root string) string {
	b := run(root, bunExecutable(), "--version")
	g := run(root, integrationDefault(os.Getenv("GO"), "go"), "version")
	return fmt.Sprintf("%d %s\n%d %s", b.code, strings.TrimSpace(b.stdout), g.code, strings.TrimSpace(g.stdout))
}

func (r verificationRun) publish(root string) error {
	dir := filepath.Join(root, orch, "verification")
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".run-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err := errors.Join(json.NewEncoder(f).Encode(r), f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(dir, r.Card+".json"))
}

func runIntegrationChecks(root, slice, card, head string, checks []integrationCheck, retry bool, runCheck func(integrationCheck) result) *issue {
	if len(checks) == 0 {
		return nil
	}
	if !verificationCard.MatchString(card) {
		return &issue{Code: "card-evidence", Message: "invalid launch card ID: " + card, Fix: "check the station's card binding"}
	}
	dir := filepath.Join(root, orch, "verification")
	progressError := func(err error) *issue {
		return &issue{Code: "check-progress", Message: err.Error(), Fix: "make " + dir + " writable"}
	}
	if err := os.MkdirAll(dir, 0755); err != nil {
		return progressError(err)
	}
	lock, err := os.OpenFile(filepath.Join(dir, card+".lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return progressError(err)
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return progressError(err)
	}
	run := verificationRun{Card: card, Slice: slice, Commit: head, Toolchain: verificationToolchain(root), Checks: make(map[string]verificationCheck, len(checks))}
	var saved verificationRun
	if bytes, err := os.ReadFile(filepath.Join(dir, card+".json")); err == nil {
		if json.Unmarshal(bytes, &saved) != nil || saved.Card != card || saved.Slice != slice || saved.Commit != head || saved.Toolchain != run.Toolchain {
			saved.Checks = nil
		}
	}
	for _, c := range checks {
		if strings.TrimSpace(c.Command) == "" {
			return &issue{Code: "card-evidence", Message: fmt.Sprintf("%s %s has no command", card, c.ID), Fix: "restore the accepted command for " + card + " " + c.ID + " on the board"}
		}
		run.Checks[c.ID] = verificationCheck{Command: c.Command, State: "queued"}
		if prior := saved.Checks[c.ID]; prior.Command == c.Command && (prior.State == "passed" || !retry && prior.State == "failed") {
			run.Checks[c.ID] = prior
		}
	}
	var progressFailed bool
	publish := func() {
		if !progressFailed {
			if err := run.publish(root); err != nil {
				integrationSay("cannot publish check progress: " + err.Error())
				progressFailed = true
			}
		}
	}
	for _, c := range checks {
		label := card + " " + c.ID
		if prior := run.Checks[c.ID]; prior.State == "passed" {
			if retry {
				integrationSay(fmt.Sprintf("check   %s: %s at %s (already passed)", label, c.Command, integrationShort(head)))
				integrationSay(prior.Detail)
			}
			continue
		} else if prior.State == "failed" {
			// The background verifier does not retry an unchanged failing command.
			return nil
		}
		run.Checks[c.ID] = verificationCheck{Command: c.Command, State: "running"}
		publish()
		integrationSay(fmt.Sprintf("check   %s: %s at %s", label, c.Command, integrationShort(head)))
		r := runCheck(c)
		output := integrationTrimEnd(r.output())
		integrationSay(output)
		state := "passed"
		if r.code != 0 {
			state = "failed"
		}
		detail := fmt.Sprintf("Exit %d", r.code)
		if n := len(output); n > 0 {
			if n > 800 {
				output = output[n-800:]
			}
			detail += "\n" + output
		}
		run.Checks[c.ID] = verificationCheck{Command: c.Command, State: state, Detail: detail}
		publish()
		if r.code != 0 {
			return &issue{Code: "card-command-failed", Message: fmt.Sprintf("%s at %s failed (exit %d): %s", label, integrationShort(head), r.code, c.Text), Fix: "cd " + q(filepath.Join(".stations", slice)) + " && " + c.Command}
		}
	}
	return nil
}
