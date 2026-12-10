package main

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// The pane host opens a cook's pane through Nodeterm's shim for the pane Chiperus runs in: the shim must see that
// pane's NODETERM_ session, or it refuses with "Canvas control is not available in this session", and nothing else
// of the caller's.
func TestLaunchPanePassesOnlyTheNodetermSession(t *testing.T) {
	home := t.TempDir()
	shim := filepath.Join(home, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh")
	if err := os.MkdirAll(filepath.Dir(shim), 0o700); err != nil {
		t.Fatal(err)
	}
	seen := filepath.Join(home, "env")
	if err := os.WriteFile(shim, []byte("env > '"+seen+"'\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NODETERM_CANVAS_CONTROL", "1")
	t.Setenv("NODETERM_NODE_ID", "term-chiperus")
	t.Setenv("SECRET_OF_THE_CALLER", "x")
	host := initHost{Home: home, Executable: "/j"}
	if err := launchPane(context.Background(), host, initCheckout{Root: "/k"}, launchRecord{Allocation: "a1", Station: "/k/.stations/s"}); err != nil {
		t.Fatal(err)
	}
	out, err := os.ReadFile(seen)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, kv := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if !strings.HasPrefix(kv, "PWD=") && !strings.HasPrefix(kv, "SHLVL=") && !strings.HasPrefix(kv, "_=") {
			got = append(got, kv)
		}
	}
	var session []string
	for _, kv := range os.Environ() {
		if strings.HasPrefix(kv, "NODETERM_") {
			session = append(session, kv)
		}
	}
	want := append([]string{"HOME=" + home, "PATH=/usr/bin:/bin", "LC_ALL=C"}, session...)
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("the shim saw\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}
