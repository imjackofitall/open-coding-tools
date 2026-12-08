package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func (f fixture) git(args ...string) string {
	f.t.Helper()
	cmd := exec.Command("/usr/bin/git", args...)
	cmd.Dir = f.cwd
	cmd.Env = []string{"PATH=/usr/bin:/bin", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1"}
	out, err := cmd.CombinedOutput()
	if err != nil {
		f.t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func (f fixture) planningCommit() string {
	f.t.Helper()
	f.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "Planning snapshot")
	return f.git("rev-parse", "HEAD")
}

func (f fixture) initPlanning() {
	f.t.Helper()
	f.git("init", "-qb", "main", "--template=")
	if err := os.Chmod(filepath.Join(f.cwd, ".git"), 0700); err != nil {
		f.t.Fatal(err)
	}
}

func TestPEN_4PlanningWakeRecoversOnceAcrossControllers(t *testing.T) {
	f := newFixture(t)
	f.initPlanning()
	f.planningCommit()
	f.do("register-planning", "studio", f.cwd, "refs/heads/main", "/bin/sh", "-c", `printf '%s\n' "$PLAY_PEN_INPUT" >> comparisons`)
	if out := strings.TrimSpace(string(f.do("reconcile"))); out != "[]" {
		t.Fatalf("registration baseline enqueued work: %s", out)
	}

	revision := f.planningCommit() // No live notification reaches Play Pen.
	f.concurrent(4, "reconcile")
	replay := f.run("observe", "studio")
	f.state(replay.ID, "exited")
	var want struct{ Ref, Revision string }
	if err := json.Unmarshal([]byte(replay.Request.Input), &want); err != nil || want.Ref != "refs/heads/main" || want.Revision != revision {
		t.Fatalf("comparison did not receive the exact registered ref and revision: %+v (%v)", want, err)
	}
	if out := f.run("observe", "studio"); out.ID != replay.ID || out.State != "exited" {
		t.Fatalf("live observation did not return the saved recovery run: %+v", out)
	}
	f.do("reconcile")
	if out := f.text("comparisons"); out != replay.Request.Input+"\n" {
		t.Fatalf("expected one comparison, got %q", out)
	}
	f.refuses("planning observations must use the registered ref", "submit", "studio", "chiperus", replay.Request.Operation, "forged")
	f.refuses("planning registrations require an observation", "submit", "studio", "chiperus", "arbitrary", "forged")
	f.refuses("needs current jstack admission", "submit", "studio", "chipolata", "cook", "unapproved")
}

func TestPlanningRefRefusalDoesNotStallAnotherProject(t *testing.T) {
	f := newFixture(t)
	f.initPlanning()
	f.planningCommit()
	f.git("branch", "removed")
	f.do("register-planning", "missing", f.cwd, "refs/heads/removed", "/bin/sh", "-c", `echo wrong >> comparisons`)
	f.do("register-planning", "working", f.cwd, "refs/heads/main", "/bin/sh", "-c", `echo right >> comparisons`)
	revision := f.planningCommit()
	f.git("update-ref", "refs/heads/removed", revision)
	stale := f.run("observe", "missing")
	f.git("branch", "-D", "removed")
	f.planningCommit()
	f.refuses("missing planning ref", "reconcile")
	if out := f.state(stale.ID, "not-started"); !strings.Contains(out.Evidence, "missing planning ref") {
		t.Fatalf("a removed ref did not refuse its queued comparison: %+v", out)
	}
	r := f.run("observe", "working")
	f.state(r.ID, "exited")
	if out := f.text("comparisons"); out != "right\n" {
		t.Fatalf("missing ref stalled or contaminated the other comparison: %q", out)
	}
}

func TestPlanningObservationRefusesAReplacedCheckout(t *testing.T) {
	f := newFixture(t)
	f.initPlanning()
	f.planningCommit()
	f.do("register-planning", "studio", f.cwd, "refs/heads/main", "/bin/sh", "-c", `echo wrong >> comparisons`)
	f.planningCommit()
	before := f.run("observe", "studio")
	if err := os.Rename(filepath.Join(f.cwd, ".git"), filepath.Join(f.root, "old-git")); err != nil {
		t.Fatal(err)
	}
	f.initPlanning()
	f.planningCommit()
	f.refuses("registered planning Git directory changed", "observe", "studio")
	f.refuses("registered planning Git directory changed", "reconcile")
	if out := f.state(before.ID, "not-started"); !strings.Contains(out.Evidence, "registered planning Git directory changed") {
		t.Fatalf("previously queued comparison was not refused at spawn: %+v", out)
	}
	if out := f.text("comparisons"); out != "" {
		t.Fatalf("replacement checkout enqueued a comparison: %q", out)
	}
}

func TestPlanningObservationRefusesSupersededQueuedRevision(t *testing.T) {
	f := newFixture(t)
	f.initPlanning()
	f.planningCommit()
	f.do("register-planning", "studio", f.cwd, "refs/heads/main", "/bin/sh", "-c", `printf '%s\n' "$PLAY_PEN_INPUT" >> comparisons`)
	f.planningCommit()
	old := f.run("observe", "studio")
	newRevision := f.planningCommit()
	f.do("reconcile")
	if out := f.state(old.ID, "not-started"); !strings.Contains(out.Evidence, "planning ref advanced") {
		t.Fatalf("queued revision was not refused after the ref advanced: %+v", out)
	}
	f.do("reconcile")
	current := f.run("observe", "studio")
	f.state(current.ID, "exited")
	if out := f.text("comparisons"); out != current.Request.Input+"\n" || !strings.Contains(out, newRevision) {
		t.Fatalf("expected just the current comparison, got %q", out)
	}
}
