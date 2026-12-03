package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const (
	areaDir    = ".plans/kitchen"
	areaReadme = areaDir + "/README.md"
	areaText   = "---\ntitle: The kitchen\nprefix: KIT\nstatus: active\n---\n\n# The kitchen\n\nCards about the kitchen itself.\n"
	cardTitle  = "Write the first order"
	modules    = "board,overview,git,machine"
	dash       = "dashboard/bin/dash"
)

var writes = []string{"kitchen", "dashboard", ".omp/extensions/house-rules.ts", ".omp/extensions/jstack-todos.ts", ".claude/settings.json", ".gitignore", "kitchen.config"}
var shared = []string{"worker.md", "craft.md", "hooks", "git-hooks", "trail", "executive-chef", "cli", "orders", "invariants", "formal", "dashboard/core", "dashboard/app", "dashboard/bin", "dashboard/modules", "dashboard/package.json", "dashboard/tsconfig.json", "dashboard/next.config.ts", "dashboard/proxy.ts", "dashboard/vitest.config.ts", "dashboard/VERSION"}
var watched = []string{".claude/settings.json", ".gitignore", "dashboard/dash.config.ts", "dashboard/.gitignore", "kitchen.config", ".omp/extensions/house-rules.ts", ".omp/extensions/jstack-todos.ts"}
var install = []string{"bun", "run", "--no-install", "--no-env-file", "jstack/harness/frozen-install.ts"}
var docs = []string{"npm", "run", "check"}
var tests = []string{"jstack/test.sh"}
var ignoreScratch = []string{"git", "check-ignore", "-q", ".scratch/dash/dash.log"}
var ignoreLocks = []string{"git", "check-ignore", "-q", "card.md.lock"}
var ignoreArea = []string{"git", "check-ignore", "-q", areaReadme}

type meta struct {
	name, title, writes string
	network             bool
}

var kitchenSteps = []meta{
	{"checks", "the checks", "nothing", false},
	{"checkout", "the checkout", "nothing", false},
	{"kitchen", "the kitchen", "nothing", false},
	{"sync", "copy jstack in", "kitchen/ (with kitchen/invariants-baseline.json), dashboard/, .omp/extensions/", false},
	{"team", "the team", "kitchen.config, and its [commit] once you say yes", false},
	{"board", "the board", ".plans/kitchen/ and its first card, each its own commit; .git/jstack/card.key", false},
	{"gates", "the gates", ".claude/settings.json, git's core.hooksPath", false},
	{"card", "the kitchen's card", "dashboard/dash.config.ts, dashboard/.gitignore, .gitignore", false},
	{"build", "the build", "dashboard/node_modules/, dashboard/.next/, a Keychain item, .git/jstack/owner.pub", true},
	{"key", "start the display", ".scratch/dash/", false},
	{"login", "start at login", "~/Library/LaunchAgents/", false},
	{"plate", "plate it", "a commit", false},
}
var workshopSteps = append(kitchenSteps[:3:3], meta{"install", "frozen Bun install", "node_modules/", true}, meta{"docs", "the docs check", "docs/_site/", false}, meta{"tests", "jstack's tests", ".scratch/test/", false})
var undoSteps = []meta{{"undo", "undo", "", false}}

const team = `# %s's kitchen. Edit [team] to run your own agents; open-cook reads cook.

[paths.shared]
trail = "work/trail"
faults = "work/faults.tsv"
todos = "work/todos"

[team]
coordinator = "omp"
cook = "omp --auto-approve --max-cost 10"
`

func jcli(j string, args ...string) []string {
	return append([]string{"node", j + "/cli/jstack.ts"}, args...)
}
func syncArgs(j string, dry bool) []string {
	a := jcli(j, "sync", "--from", j, "--to", ".")
	if dry {
		a = append(a, "--dry-run")
	}
	return append(a, "--json")
}
func hooksArgs(runtime string, dry bool) []string {
	a := jcli("kitchen", "hooks", "--kitchen", ".", "--runtime", runtime)
	if dry {
		a = append(a, "--dry-run")
	}
	return append(a, "--json")
}
func firstCard(j string) []string {
	return []string{"node", j + "/orders/orders.ts", "new", "--kitchen", ".", "--json"}
}
func checkCopies() []string { return jcli("kitchen", "check", "--kitchen", ".", "--json") }
func seedBaseline() []string {
	return []string{"node", "kitchen/invariants/invariants.ts", "--tighten"}
}
func learn() []string                  { return jcli("kitchen", "commit", "learn", "--json") }
func showDash(args ...string) []string { return append([]string{dash}, args...) }
func cardInit(card fields) []string {
	return showDash("init", "--kitchen", text(card["name"], "undefined"), "--chef", text(card["chef"], "undefined"), "--port", text(card["port"], "undefined"), "--modules", text(card["modules"], "undefined"))
}
func stepAdd(paths []string) []string { return append([]string{"git", "add", "--"}, paths...) }
func plateCommit(version string) []string {
	return []string{"git", "commit", "-m", "Build the kitchen from jstack " + version}
}
func teamWrite() []string { return []string{"sh", "-c", "set -C; cat > kitchen.config"} }
func areaWrite() []string {
	return []string{"sh", "-c", "mkdir -p " + areaDir + " && set -C && cat > " + areaReadme}
}
func areaCommit() []string {
	return []string{"git", "commit", "-m", "Open the kitchen's board", "--", areaReadme}
}
func smoke(repo string) (string, string) {
	payload := `{"tool_name":"Bash","cwd":` + jsonWord(repo) + `,"tool_input":{"command":"git clean -fdx"}}`
	return payload, "echo '" + payload + "' | bash kitchen/hooks/archive-not-delete.sh"
}
func ignoreLine(noNewline, scratch, locks bool) (invocation, []string) {
	s := ""
	if noNewline {
		s = `\n`
	}
	var lines []string
	if scratch {
		lines = append(lines, ".scratch/")
	}
	if locks {
		lines = append(lines, "*.md.lock")
	}
	for _, l := range lines {
		s += l + `\n`
	}
	s = "printf '" + s + "' >> .gitignore"
	return invocation{args: []string{"sh", "-c", s}, show: s}, lines
}

var nonLabel = regexp.MustCompile(`[^a-z0-9.-]+`)

func plist(kitchen string) string {
	home, err := os.UserHomeDir()
	check(err)
	return filepath.Join(home, "Library/LaunchAgents", "com.jstack.dash."+nonLabel.ReplaceAllString(strings.ToLower(kitchen), "-")+".plist")
}
func keychain(verb, kitchen string) []string {
	return []string{"security", verb + "-generic-password", "-s", "jstack dash owner", "-a", kitchen}
}

func previews(cmds ...[]string) []string {
	out := make([]string, 0, len(cmds))
	for _, c := range cmds {
		if len(c) != 0 {
			out = append(out, quote(c...))
		}
	}
	return out
}

func preview(x result) string {
	e := envelope(x.out)
	if e == nil {
		if x.exit == 0 {
			return "previewed"
		}
		return fmt.Sprintf("the preview exited %v", x.status())
	}
	if e["ok"] != true {
		if a := as[[]any](e["errors"]); len(a) != 0 {
			return "would refuse: " + text(obj(a[0])["message"], fmt.Sprintf("exit %v", e["exit"]))
		}
		return fmt.Sprintf("would refuse: exit %v", e["exit"])
	}
	d := obj(e["data"])
	if _, a := d["added"].([]any); a {
		return "would add" + strings.TrimPrefix(changes(d), "added")
	}
	return "previewed"
}

func changes(d fields) string {
	return fmt.Sprintf("added %d, changed %d, removed %d", len(as[[]any](d["added"])), len(as[[]any](d["changed"])), len(as[[]any](d["removed"])))
}
