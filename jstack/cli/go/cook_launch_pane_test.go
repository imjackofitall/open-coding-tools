package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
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

// In Play Pen, the cook's pane opens through one open_pane call to PLAY_PEN_MCP, never Nodeterm's shim, with the
// launcher in the station, the card's title and the cook's model, and show false so the chef's pane stays shown.
func TestLaunchPaneAsksPlayPenForTheCookPane(t *testing.T) {
	var got map[string]any
	answer := `{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"Opened a1: Lock the amp"}]}}`
	pen := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("Play Pen got %s, want POST", r.Method)
		}
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Error(err)
		}
		io.WriteString(w, answer)
	}))
	defer pen.Close()
	t.Setenv("PLAY_PEN_MCP", pen.URL+"/mcp")
	// home holds no shim, so a launch that still went through Nodeterm fails.
	host := initHost{Home: t.TempDir(), Executable: "/j"}
	l := launchRecord{Allocation: "a1", Station: "/k/.stations/STU-9", Title: "Lock the amp", Model: "openai-codex/gpt-6.2-sol"}
	if err := launchPane(context.Background(), host, initCheckout{Root: "/k"}, l); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{"jsonrpc": "2.0", "id": 1.0, "method": "tools/call", "params": map[string]any{"name": "open_pane", "arguments": map[string]any{
		"id": "a1", "title": "Lock the amp", "command": "/j __launch-cook /k a1", "cwd": "/k/.stations/STU-9", "model": "openai-codex/gpt-6.2-sol", "show": false}}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Play Pen got %v\nwant %v", got, want)
	}

	// A refusal fails the launch, as a failed shim does, so the launch is undone.
	answer = `{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"tmux: duplicate session"}],"isError":true}}`
	if err := launchPane(context.Background(), host, initCheckout{Root: "/k"}, l); err == nil || !strings.Contains(err.Error(), "tmux: duplicate session") {
		t.Fatalf("a refused open_pane gave %v, want the refusal", err)
	}
	answer = `{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"Method not found"}}`
	if err := launchPane(context.Background(), host, initCheckout{Root: "/k"}, l); err == nil {
		t.Fatal("a JSON-RPC error opened the pane")
	}
	pen.Close()
	if err := launchPane(context.Background(), host, initCheckout{Root: "/k"}, l); err == nil {
		t.Fatal("an unreachable Play Pen opened the pane")
	}
}

// In a Play Pen pane, Chipolata knows its terminal by tmux's variables: without them the cook refuses with "needs an
// interactive colour terminal". Writing and reviewing cooks share this environment.
func TestChipolataEnvCarriesTheTmuxPane(t *testing.T) {
	t.Setenv("TERM", "xterm-ghostty")
	t.Setenv("TMUX", "/private/tmp/tmux-501/play-pen,4242,0")
	t.Setenv("TMUX_PANE", "%3")
	t.Setenv("SECRET_OF_THE_CALLER", "x")
	env := initChipolataEnv(initHost{Home: "/h"}, "/n")
	for _, kv := range []string{"TERM=xterm-ghostty", "TMUX=/private/tmp/tmux-501/play-pen,4242,0", "TMUX_PANE=%3"} {
		if !slices.Contains(env, kv) {
			t.Errorf("the cook's environment lacks %s: %v", kv, env)
		}
	}
	if slices.Contains(env, "SECRET_OF_THE_CALLER=x") {
		t.Errorf("the cook's environment carries the caller's other variables: %v", env)
	}
}
