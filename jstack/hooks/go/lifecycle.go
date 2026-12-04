package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

var (
	commitCommand  = rx(`(^|[;&|(` + "`" + `[:space:]])git([[:space:]]+-[cC][[:space:]]+[^[:space:]]+)*[[:space:]]+commit([[:space:]]|$)`)
	fixMessage     = rx(`(^|["'=[:space:]])fix(\([^)]*\))?!?:`)
	idWithBoundary = rx(`(^|[^A-Za-z0-9])[A-Z][A-Z0-9]*-[0-9]+`)
	requirementID  = rx(`[A-Z][A-Z0-9]*-[0-9]+$`)
	allChanges     = rx(`[[:space:]](--all|-[A-Za-z]*a[A-Za-z]*)([[:space:]]|$)`)
	newRequirement = rx(`^\+.*Requirement:[[:space:]]+[A-Z][A-Z0-9]*-[0-9]+`)
)

func invariants(e event) string {
	if e.lower != "bash" || hit(commitCommand, e.cmd) == "" || hit(fixMessage, e.cmd) == "" {
		return ""
	}
	inv, err := installed("invariants")
	if err != nil {
		return "Blocked: " + err.Error()
	}
	// A failed Invariants check can still return the requirement list.
	out, _ := exec.Command(inv, "--json", "--root", e.root).Output()
	var data struct {
		Data *struct{ Requirements []struct{ ID string } }
	}
	if json.Unmarshal(out, &data) != nil || data.Data == nil || data.Data.Requirements == nil {
		return fmt.Sprintf("Blocked: %q --json gave no requirement list, so this gate cannot check this fix commit. Run it to see why.", inv)
	}
	for line := range strings.SplitSeq(e.cmd, "\n") {
		for _, m := range idWithBoundary.FindAllString(line, -1) {
			id := requirementID.FindString(m)
			for _, known := range data.Data.Requirements {
				if known.ID == id {
					return ""
				}
			}
		}
	}
	ref := "--cached"
	if hit(allChanges, e.cmd) != "" {
		ref = "HEAD"
	}
	diff, _ := exec.Command("git", "-C", e.cwd, "diff", ref, "-U0").Output()
	for line := range strings.SplitSeq(string(diff), "\n") {
		if !strings.HasPrefix(line, "+++") && newRequirement.MatchString(line) {
			return ""
		}
	}
	return "Blocked: a fix names the requirement it restores (invariants, not bandaids). This message names no requirement ID the kitchen knows, and the commit adds no Requirement block.\n" +
		"Put the ID in the message, e.g. \"fix(cli): restores SYNC-1, an edited copy is never overwritten\", or add the missing `Requirement: <ID> <Name>` block and its test to this commit.\n" +
		fmt.Sprintf("%q lists the IDs. If the fix restores nothing a requirement states, it is a bandaid: find the rule it breaks.", inv)
}

var plans = rx(`(^|[^[:alnum:]_])\.plans([/[:space:]"';|&)]|$)`)
var cardPath = rx(`^\.plans/[^/]+/cards/([A-Z][A-Z0-9]*-[1-9][0-9]*)\.md$`)

func orders(e event) string {
	var file string
	if e.fileTool() {
		file = abs(e.cwd, e.file("file_path", "notebook_path"))
		if !strings.HasPrefix(filepath.Clean(file), filepath.Clean(e.root)+"/.plans/") {
			return ""
		}
	} else if e.lower == "bash" && hit(plans, e.cmd) != "" {
		info, err := os.Stat(e.root + "/.plans")
		if err != nil || !info.IsDir() {
			return ""
		}
	} else {
		return ""
	}
	jstack, err := installed("jstack")
	if err != nil {
		return err.Error()
	}
	cmd := exec.Command(jstack, "orders", "check", "--kitchen", e.root)
	cmd.Dir = e.root
	out, err := cmd.CombinedOutput()
	if err != nil {
		if len(out) == 0 {
			out = []byte(err.Error())
		}
		return "The orders check fails after that edit under .plans/. Fix each one:\n" + text(string(out))
	}
	if file == "" || e.body["hook_event_name"] != "PostToolUse" || obj(e.body["tool_response"])["is_error"] == true {
		return ""
	}
	rel, err := filepath.Rel(e.root, file)
	if err != nil {
		return ""
	}
	match := cardPath.FindStringSubmatch(rel)
	if match == nil {
		return ""
	}
	// The ID lookup must name the file actually written, not a symlink target.
	root, err := filepath.EvalSymlinks(e.root)
	if err != nil {
		return ""
	}
	resolved, err := filepath.EvalSymlinks(file)
	if err != nil || resolved != filepath.Join(root, rel) || !regular(resolved) {
		return ""
	}
	cmd = exec.Command(jstack, "card", "lint", match[1], "--kitchen", e.root)
	cmd.Dir = e.root
	out, err = cmd.CombinedOutput()
	if err == nil {
		return ""
	}
	if len(out) == 0 {
		out = []byte(err.Error())
	}
	if exit, ok := err.(*exec.ExitError); ok && exit.ExitCode() == 1 {
		return "The write already landed. Card lint found issues in " + match[1] + ":\n" + text(string(out))
	}
	return "The write already landed, but card lint could not check " + match[1] + ":\n" + text(string(out))
}

var stateClaims = []struct {
	claim          string
	word, evidence *regexp.Regexp
}{
	{"built", rx(`(?i)\bbuilt\b`), rx(`(?i)build|make|cargo|swift|xcodebuild|tsc|vite|webpack|gradle|ninja|` + psEvidence)},
	{"deployed", rx(`(?i)\bdeployed\b`), rx(`(?i)deploy|vercel|wrangler|kubectl|fly |gh (run|workflow)`)},
	{"failed", rx(`(?i)\bfailed\b`), testEvidence},
	{"green", rx(`(?i)\bgreen\b`), testEvidence},
	{"merged", rx(`(?i)\bmerged\b`), rx(`(?i)git (merge|log|branch|status|rebase)|gh pr`)},
	{"passed", rx(`(?i)\bpassed\b`), testEvidence},
	{"pushed", rx(`(?i)\bpushed\b`), rx(`(?i)git (push|status|log|ls-remote|fetch|rev-parse)|gh (pr|run)`)},
	{"queued", rx(`(?i)\bqueued\b`), rx(`(?i)queue|gh (run|workflow)|` + psEvidence)},
	{"red", rx(`(?i)\bred\b`), testEvidence},
}

const psEvidence = `(^|[[:space:];&|/(])ps [a-z]`

var testEvidence = rx(`(?i)test|check|lint|spec|build|make|cargo|swift|xcodebuild|tsc|pytest|vitest|jest|playwright|gh (run|pr)|` + psEvidence)

func truth(v any) bool { return v != nil && v != false }

func statusClaim(e event) string {
	if text(coalesce(e.body, "stop_hook_active")) == "true" {
		return ""
	}
	reply := text(coalesce(e.body, "last_assistant_message"))
	var cmds, fallback []string
	if transcript := text(coalesce(e.body, "transcript_path")); transcript != "" {
		body, _ := os.ReadFile(transcript)
		for line := range strings.SplitSeq(string(body), "\n") {
			var entry object
			if json.Unmarshal([]byte(line), &entry) != nil {
				continue
			}
			content := obj(entry["message"])["content"]
			blocks := list(content)
			switch entry["type"] {
			case "user":
				fallback = fallback[:0]
				if !truth(entry["isMeta"]) {
					if _, ok := content.(string); ok {
						cmds = cmds[:0]
					}
					for _, block := range blocks {
						if obj(block)["type"] != "tool_result" {
							cmds = cmds[:0]
							break
						}
					}
				}
			case "assistant":
				if s, ok := content.(string); ok {
					fallback = append(fallback, s)
				}
				for _, block := range blocks {
					b := obj(block)
					switch b["type"] {
					case "text":
						fallback = append(fallback, text(b["text"]))
					case "tool_use":
						if asciiLower(text(b["name"])) == "bash" {
							cmds = append(cmds, text(coalesce(obj(b["input"]), "command")))
						}
					}
				}
			}
		}
	}
	if reply == "" {
		reply = strings.Join(fallback, "\n")
	}
	if reply == "" {
		return ""
	}
	commands := strings.Join(cmds, "\n")
	var missing strings.Builder
	for _, r := range stateClaims {
		if r.word.MatchString(reply) && hit(r.evidence, commands) == "" {
			missing.WriteString(" " + r.claim)
		}
	}
	if missing.Len() == 0 {
		return ""
	}
	out := json.NewEncoder(os.Stdout)
	out.SetEscapeHTML(false)
	_ = out.Encode(struct {
		Decision string `json:"decision"`
		Reason   string `json:"reason"`
	}{
		"block", "Blocked: the reply says" + missing.String() + ", but no command run this turn could show it.\n" +
			"Run the command that shows the state (the tests, the build, git status or git log, gh run, ps) and cite its output, or take the claim out of the reply.",
	})
	return ""
}
