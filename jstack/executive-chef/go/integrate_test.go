package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func receiptKitchen(t *testing.T) (string, string, string, func(map[string]any, ...map[string]any), destinationAccount) {
	t.Helper()
	root := t.TempDir()
	source, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	adapter := t.TempDir()
	fixtureLegacyBridge(t, source, adapter, filepath.Join(home, "Library", "Application Support", "jstack"))
	if err := os.Symlink(filepath.Join(source, "jstack", "cli"), filepath.Join(adapter, "jstack", "cli")); err != nil {
		t.Fatal(err)
	}
	t.Setenv("JSTACK_ROOT", adapter)
	t.Setenv("HOME", root)
	t.Setenv("NODETERM_NODE_ID", "")
	must := func(r result) string {
		t.Helper()
		if r.code != 0 {
			t.Fatalf("setup exit %d: %s", r.code, r.output())
		}
		return strings.TrimSpace(r.stdout)
	}
	put := func(rel, text string) {
		t.Helper()
		file := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(text), 0644); err != nil {
			t.Fatal(err)
		}
	}
	const cardCommand = "exit 7"
	const gateCommand = "grep -qx 'gate allowed' gate || exit 8; echo PASS live gate"
	const lock = "tree lock\n"
	put(".gitignore", ".scratch/\n.plans/\nwork/\n")
	put("bun.lock", lock)
	put("kitchen.config", "[tests]\ncommand = "+fmt.Sprintf("%q", gateCommand)+"\n")
	cardFile := ".plans/studio/cards/PS-13.md"
	card, err := os.ReadFile(filepath.Join(source, "jstack/cli/fixtures/kitchen", cardFile))
	if err != nil {
		t.Fatal(err)
	}
	put(cardFile, strings.Replace(string(card), "how: look\n    command: null", "how: command\n    command: "+fmt.Sprintf("%q", cardCommand), 1))
	g := func(args ...string) string { return must(git(root, args...)) }
	g("init", "-q", "-b", "main")
	g("config", "user.name", "Test")
	g("config", "user.email", "test@example.com")
	g("config", "core.hooksPath", "/dev/null")
	g("config", "commit.gpgSign", "false")
	g("add", "-A")
	g("commit", "-qm", "base")
	main := g("rev-parse", "HEAD")
	station := func(args ...string) {
		must(run(root, bunExecutable(), append([]string{integrationScript(root), "station"}, args...)...))
	}
	put(sentDir+"/A.md", "# PS-13: Show who holds each card\n")
	station("new", "A", "--holder", "earlier-cook")
	station("reclaim", "A")
	station("new", "A", "--holder", "current-cook")
	put(".stations/A/candidate", "candidate\n")
	g("-C", ".stations/A", "add", "candidate")
	g("-C", ".stations/A", "commit", "-qm", "candidate")
	head := g("rev-parse", "slice/A")
	tree := g("rev-parse", head+"^{tree}")
	put(lanesDir+"/A/review.md", "PASS "+head+"\nBy: reviewer\nCommand: inspect the candidate\n")
	put("bun.lock", "dirty lock\n")
	bun := must(run(root, bunExecutable(), "--version"))
	goVersion := must(run(root, integrationDefault(os.Getenv("GO"), "go"), "version"))
	write := func(cardPatch map[string]any, gatePatches ...map[string]any) {
		row := func(card, item any, command, label string, patch map[string]any) string {
			log := orch + "/receipts/" + label + ".log"
			out := "PASS " + label + "\n"
			put(log, out)
			r := map[string]any{
				"commit": head, "tree": tree, "card": card, "item": item, "command": command,
				"toolchain": map[string]string{"bun": bun, "go": goVersion},
				"inputs":    fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join([]string{tree, lock, bun, goVersion}, "\x00")))),
				"exit":      0, "log": log, "logSha256": fmt.Sprintf("%x", sha256.Sum256([]byte(out))),
				"by": "independent-taster", "at": "2026-12-01T10:00:00Z",
			}
			for key, value := range patch {
				if versions, ok := value.(map[string]string); key == "toolchain" && ok {
					for tool, version := range versions {
						r[key].(map[string]string)[tool] = version
					}
				} else {
					r[key] = value
				}
			}
			data, err := json.Marshal(r)
			if err != nil {
				t.Fatal(err)
			}
			return string(data) + "\n"
		}
		body := "truncated row\n" + row("PS-13", "a1", cardCommand, "card", cardPatch)
		for _, patch := range gatePatches {
			body += row(nil, nil, gateCommand, "gate", patch)
		}
		put(orch+"/receipts/"+head+".jsonl", body)
	}
	return root, main, head, write, destinationAccount{Home: home, UID: uint32(os.Getuid())}
}

func TestIntegrateReceiptPassesCardAndGate(t *testing.T) {
	root, _, head, write, host := receiptKitchen(t)
	t.Chdir(root)
	write(nil, nil)
	if code := integrateWithFence([]string{"A", "--keep-open", "--no-push", "--trail", "work/trail.tsv"}, host.legacyLanding); code != 0 {
		t.Fatalf("receipts did not land the candidate: exit %d", code)
	}
	if got := strings.TrimSpace(git(root, "rev-parse", "main").stdout); got != head {
		t.Fatalf("main = %s, want %s", got, head)
	}
}

func TestIntegrateReceiptFallsBackWhenEvidenceDoesNotMatch(t *testing.T) {
	root, main, _, write, host := receiptKitchen(t)
	t.Chdir(root)
	cases := []struct {
		name string
		card map[string]any
		gate []map[string]any
	}{
		{"commit", map[string]any{"commit": "another"}, nil},
		{"tree", map[string]any{"tree": "another"}, nil},
		{"inputs", map[string]any{"inputs": "another"}, nil},
		{"bun", map[string]any{"toolchain": map[string]string{"bun": "another"}}, nil},
		{"go", map[string]any{"toolchain": map[string]string{"go": "another"}}, nil},
		{"earlier cook", map[string]any{"by": "Earlier-Cook."}, nil},
		{"current cook", map[string]any{"by": "current-cook"}, nil},
		{"card", map[string]any{"card": "PS-12"}, nil},
		{"item", map[string]any{"item": "a2"}, nil},
		{"command", map[string]any{"command": "true"}, nil},
		{"failed taste", map[string]any{"exit": 7}, nil},
		{"tampered log", map[string]any{"logSha256": "another"}, nil},
		{"missing gate receipt", nil, nil},
		{"self-authored gate receipt", nil, []map[string]any{{"by": "earlier-cook"}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			write(tc.card, tc.gate...)
			if code := integrateWithFence([]string{"A", "--keep-open", "--no-push", "--trail", "work/trail.tsv"}, host.legacyLanding); code != 3 {
				t.Fatalf("failing fallback exit = %d, want 3", code)
			}
			if got := strings.TrimSpace(git(root, "rev-parse", "main").stdout); got != main {
				t.Fatalf("main moved to %s after failing the required command", got)
			}
		})
	}
}
