package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// leasedStation makes station Alpha leased to allocation alloc-1 and works in it.
func leasedStation(t *testing.T) string {
	t.Setenv("GIT_CONFIG_GLOBAL", "/dev/null")
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	kitchen := filepath.Join(dir, "kitchen")
	station := filepath.Join(kitchen, ".stations", "Alpha")
	for _, args := range [][]string{
		{"init", "--quiet", kitchen},
		{"-C", kitchen, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "--allow-empty", "-m", "start"},
		{"-C", kitchen, "worktree", "add", "--quiet", "-b", "slice/Alpha", station},
	} {
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	lease := `{"slice":"Alpha","holder":"cook-alpha","card":"WORK-1","allocationId":"alloc-1"}`
	if err := os.WriteFile(filepath.Join(kitchen, ".git", "worktrees", "Alpha", "jstack-lease.json"), []byte(lease), 0600); err != nil {
		t.Fatal(err)
	}
	t.Chdir(station)
	return station
}

// Inside a Chipolata cook the gate takes the destination from Chipolata's answer, and refuses one that is missing,
// unreadable, forged for another station or allocation, or names no destination (CHP-7).
func TestDestinationAnswer(t *testing.T) {
	station := leasedStation(t)
	answers := t.TempDir()
	answer := func(name, body string, mode os.FileMode) string {
		file := filepath.Join(answers, name)
		if err := os.WriteFile(file, []byte(body), mode); err != nil {
			t.Fatal(err)
		}
		return file
	}
	for _, c := range []struct{ name, file, refusal string }{
		{"code", answer("code", `{"station":"Alpha","allocation":"alloc-1","state":"code"}`, 0400), ""},
		{"unmanaged", answer("unmanaged", `{"station":"Alpha","allocation":"alloc-1","state":"unmanaged"}`, 0400), ""},
		{"plans", answer("plans", `{"station":"Alpha","allocation":"alloc-1","state":"plans"}`, 0400), "private plans checkout is protected"},
		{"missing", filepath.Join(answers, "missing"), "cannot read Chipolata's destination answer"},
		{"unreadable", answer("unreadable", `{"station":"Alpha","allocation":"alloc-1","state":"code"}`, 0000), "cannot read Chipolata's destination answer"},
		{"not JSON", answer("garbage", `code`, 0400), "cannot read Chipolata's destination answer"},
		{"extra field", answer("extra", `{"station":"Alpha","allocation":"alloc-1","state":"code","trusted":true}`, 0400), "cannot read Chipolata's destination answer"},
		{"two answers", answer("two", `{"station":"Alpha","allocation":"alloc-1","state":"code"}{}`, 0400), "cannot read Chipolata's destination answer"},
		{"another station", answer("station", `{"station":"Beta","allocation":"alloc-1","state":"code"}`, 0400), "another station or allocation"},
		{"another allocation", answer("allocation", `{"station":"Alpha","allocation":"alloc-2","state":"code"}`, 0400), "another station or allocation"},
		{"no destination", answer("state", `{"station":"Alpha","allocation":"alloc-1","state":""}`, 0400), "names no destination"},
	} {
		t.Run(c.name, func(t *testing.T) {
			err := refuseManagedPlans(station, answeredDestination(c.file))
			if c.refusal == "" && err != nil || c.refusal != "" && (err == nil || !strings.Contains(err.Error(), c.refusal)) {
				t.Fatalf("refusal = %v, want %q", err, c.refusal)
			}
		})
	}
}

// A disposable owner installation answering plans decides, even when the variable names a forged code answer for
// this station. The answer counts only when the installation cannot run (CHP-7).
func TestDestinationClassifierPrefersTheInstallation(t *testing.T) {
	station := leasedStation(t)
	forged := filepath.Join(t.TempDir(), "forged")
	if err := os.WriteFile(forged, []byte(`{"station":"Alpha","allocation":"alloc-1","state":"code"}`), 0400); err != nil {
		t.Fatal(err)
	}
	t.Setenv(destinationAnswerEnv, forged)
	installation := func(mode os.FileMode) destinationAccount {
		home, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		bin := filepath.Join(home, "Library", "Application Support", "jstack", "bin")
		if err := os.MkdirAll(bin, 0700); err != nil {
			t.Fatal(err)
		}
		launcher := "#!/bin/sh\nprintf '%s' '{\"State\":\"protected\",\"Destination\":{\"Kind\":\"plans\"}}'\n"
		if err := os.WriteFile(filepath.Join(bin, "jstack"), []byte(launcher), mode); err != nil {
			t.Fatal(err)
		}
		return destinationAccount{Home: home, UID: uint32(os.Getuid())}
	}
	err := refuseManagedPlans(station, destinationClassifier(installation(0700).hook))
	if err == nil || !strings.Contains(err.Error(), "private plans checkout is protected") {
		t.Fatalf("the forged answer replaced the installation's plans: refusal = %v", err)
	}
	if err := refuseManagedPlans(station, destinationClassifier(installation(0600).hook)); err != nil {
		t.Fatalf("an installation that cannot run did not fall back to the answer: %v", err)
	}
}
