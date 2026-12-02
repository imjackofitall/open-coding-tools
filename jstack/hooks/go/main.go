package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

type object = map[string]any

type event struct {
	body, input                      object
	tool, lower, cwd, root, cmd, dir string
}

func obj(v any) object { o, _ := v.(object); return o }
func list(v any) []any { a, _ := v.([]any); return a }

// jq's // treats false and null as absent; an empty string is present.
func coalesce(o object, keys ...string) any {
	for _, k := range keys {
		v := o[k]
		if v != nil && v != false {
			return v
		}
	}
	return nil
}

func text(v any) string {
	switch v := v.(type) {
	case nil:
		return ""
	case string:
		return strings.TrimRight(strings.ReplaceAll(v, "\x00", ""), "\n")
	default:
		var b bytes.Buffer
		enc := json.NewEncoder(&b)
		enc.SetEscapeHTML(false)
		_ = enc.Encode(v)
		return strings.TrimSuffix(b.String(), "\n")
	}
}

func asciiLower(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' {
			return r + 'a' - 'A'
		}
		return r
	}, s)
}

const space = " \t\r\n\v\f"

func abs(cwd, p string) string {
	if strings.HasPrefix(p, "/") {
		return p
	}
	return cwd + "/" + p
}

func bare(s string) string { return s[strings.LastIndexByte(s, '/')+1:] }

func regular(p string) bool {
	i, err := os.Stat(p)
	return err == nil && i.Mode().IsRegular()
}

func rx(s string) *regexp.Regexp { return regexp.MustCompile(s) }

// grep runs each expression over one line at a time.
func hit(re *regexp.Regexp, s string) string {
	for line := range strings.SplitSeq(s, "\n") {
		if m := re.FindString(line); m != "" {
			return m
		}
	}
	return ""
}

func (e event) file(keys ...string) string { return text(coalesce(e.input, keys...)) }

func (e event) fragments(first ...string) string {
	var stringsOnly []string
	add := func(o object, k string) {
		if s, ok := o[k].(string); ok {
			stringsOnly = append(stringsOnly, s)
		}
	}
	for _, k := range first {
		add(e.input, k)
	}
	for _, edit := range list(e.input["edits"]) {
		add(obj(edit), first[len(first)-1])
	}
	return text(strings.Join(stringsOnly, "\n"))
}

func (e event) readOnly() bool {
	switch e.lower {
	case "read", "grep", "glob", "ls":
		return true
	}
	return false
}

func (e event) fileTool() bool {
	switch e.lower {
	case "write", "edit", "multiedit", "notebookedit":
		return true
	}
	return false
}

func installed(name string) (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	file := filepath.Join(filepath.Dir(exe), name)
	if !regular(file) {
		return "", fmt.Errorf("%s is missing. From the source checkout run: bash jstack/harness/go/install.sh [KITCHEN_ROOT]", file)
	}
	return file, nil
}

// Exit 2 sends the blocking reason to the agent. Long reasons go in a log.
// Requirement: GATE-6 A gate's reason over 4 KB is cut and kept whole in a log
// A reason over 4 KB MUST reach the agent cut to 4 KB, ending with the path of
// .scratch/hooks/<ts>.log, which holds the whole text.
// Scenario: WHEN a gate refuses with a 10 KB reason THEN the agent gets 4 KB and the path, and the log holds all of it.
// Relied on: GATE-6 output-cap.test.sh
func (e event) deny(msg string) int {
	const max = 4096
	if len(msg) > max {
		rel := fmt.Sprintf(".scratch/hooks/%s-%d.log", time.Now().Format("20060102T150405"), os.Getpid())
		log := abs(e.root, rel)
		err := os.MkdirAll(filepath.Dir(log), 0777)
		if err == nil {
			err = os.WriteFile(log, []byte(msg+"\n"), 0666)
		}
		tail := "\n[cut at 4 KB; full text in " + rel + "]"
		if err != nil {
			tail = "\n[cut at 4 KB; the full text could not be written to " + rel + "]"
		}
		cut := msg[:max-len(tail)-8]
		if !utf8.ValidString(cut) {
			cut = strings.ToValidUTF8(cut, "")
		}
		msg = strings.TrimRight(cut, "\n") + tail
	}
	fmt.Fprintln(os.Stderr, msg)
	return 2
}

func run(args []string, in io.Reader) int {
	if len(args) != 1 {
		fmt.Fprintln(os.Stderr, "usage: tool-hooks HOOK_SCRIPT_PATH")
		return 2
	}
	var gate func(event) string
	switch bare(args[0]) {
	case "archive-not-delete.sh":
		gate = archive
	case "invariants-commit.sh":
		gate = invariants
	case "keep-paths-in-repo.sh":
		gate = keepPaths
	case "no-in-place-edits.sh":
		gate = inPlace
	case "no-paid-route.sh":
		gate = paid
	case "no-scratch-scripts.sh":
		gate = scratchScripts
	case "no-telemetry.sh":
		gate = telemetry
	case "orders-check.sh":
		gate = orders
	case "relative-paths.sh":
		gate = relative
	case "scoped-searches.sh":
		gate = scoped
	case "status-claim.sh":
		gate = statusClaim
	default:
		fmt.Fprintf(os.Stderr, "tool-hooks: unknown hook %q\n", args[0])
		return 2
	}
	dec := json.NewDecoder(in)
	dec.UseNumber()
	var body object
	if err := dec.Decode(&body); err != nil || body == nil || dec.Decode(new(any)) != io.EOF {
		fmt.Fprintln(os.Stderr, "tool-hooks: stdin must contain one JSON object")
		return 2
	}
	dir := "."
	if n := strings.LastIndexByte(args[0], '/'); n >= 0 {
		dir = args[0][:n+1]
		if n > 0 {
			dir = dir[:n]
		}
	}
	e := event{body: body, input: obj(body["tool_input"]), dir: dir}
	e.tool = text(coalesce(body, "tool_name"))
	e.lower = asciiLower(e.tool)
	switch e.lower {
	case "ls":
		e.tool = "LS"
	case "multiedit":
		e.tool = "MultiEdit"
	case "notebookedit":
		e.tool = "NotebookEdit"
	case "bash", "write", "edit", "read", "grep", "glob":
		e.tool = strings.ToUpper(e.lower[:1]) + e.lower[1:]
	}
	if e.lower == "bash" {
		e.cmd = e.file("command")
	}
	e.cwd = text(coalesce(body, "cwd"))
	if e.cwd == "" {
		e.cwd, _ = os.Getwd()
	}
	e.root = os.Getenv("CLAUDE_PROJECT_DIR")
	if e.root == "" {
		e.root = e.cwd
	}
	if why := gate(e); why != "" {
		return e.deny(why)
	}
	return 0
}

func main() { os.Exit(run(os.Args[1:], os.Stdin)) }
