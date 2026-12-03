package main

// Requirement: REQ-2 A test counts for a requirement only by its exact ID
// A test SHALL count for CARD-3 when its name holds `CARD-3` or `CARD_3`, upper case, with no letter or digit
// before it and no digit after. It MUST NOT count for `CARD-30`, `XCARD_3`, `card_3` or `CARD3`.
// Scenario: WHEN tests name CARD-30, XCARD_3, card_3 and CARD3 THEN none counts for CARD-3.
// Scenario: WHEN a test is named test_CARD_3_holds THEN it counts for CARD-3.
// Relied on: REQ-2 a test counts only for its exact ID
//
// Requirement: REQ-1 Every requirement block takes the status its links and tests give
// A block whose every `Relied on` names a test that exists SHALL be ok. One that names a test that does not
// exist MUST be missing (planned, if it says `Planned`). One with no `Relied on` that a test is named after
// MUST be unmarked. Otherwise `Planned` is planned, `Stated` is stated, and a block that says none MUST be
// missing: every block says how it is held. Missing and unmarked fail the check, naming the block and the fix.
// One ID under two names MUST fail too.
// Scenario: WHEN a block names a test that exists THEN it is ok.
// Scenario: WHEN a block names no test and says neither Planned nor Stated THEN the check names it as missing.
// Scenario: WHEN a test is named after a block with no Relied on line THEN the check names the test and the block.
// Relied on: REQ-1 each block takes the status its links and tests give
//
// Requirement: REQ-7 A requirement jstack copied into a kitchen is held by jstack's own tests
// In a kitchen, a block in a file that kitchen/jstack.lock lists SHALL count every test it relies on as held, and that
// file SHALL count toward no source check: jstack's own tests and baseline hold it upstream, and sync copies only what
// a kitchen runs, not the display's tests. A block in the kitchen's own files MUST still name tests that exist. In
// jstack itself, which has no kitchen/jstack.lock, nothing changes.
// Scenario: WHEN a copied file's block relies on a test the kitchen does not have THEN it is ok.
// Scenario: WHEN the kitchen's own file relies on a test it does not have THEN it is missing.
// Relied on: REQ-7 a block jstack copied is held by jstack's tests
//
// Requirement: REQ-6 A proved law exists in its file and shows what the last proof run found
// Each `Proved: <file>!<law>` SHALL name a Bend file in the repo (its path from the repo root, or a path only one
// file ends with) that holds the law by name, or the check MUST fail naming the block. Its result SHALL be what the
// last proof run found (proved or failed) for that file's path from the repo root, else unknown, and a law that
// failed MUST fail the check.
// Scenario: WHEN a block names a law its file does not hold THEN the check names the block and the file.
// Scenario: WHEN the last run failed the law THEN the result is failed and the check fails.
// Scenario: WHEN a block names the file by a path only it ends with THEN the result is the one under its full path.
// Relied on: REQ-6 a proved law must exist and its last result shows
//
// Requirement: REQ-4 A source check's count per file may only fall
// Each source check SHALL count its pattern in every file its globs match, and the check MUST fail a file whose
// count is over its baseline. `--tighten` SHALL lower each count to today's and never raise one; it seeds a check
// with no baseline yet from today's counts. A kitchen adds or drops checks under `checks` in the baseline file.
// Scenario: WHEN a file gains a match over its baseline THEN the check names the file, the counts and why.
// Scenario: WHEN a file's count rose and the baseline is tightened THEN the baseline stays where it was.
// Relied on: REQ-4 a source count may only fall
//
// Requirement: REQ-3 A fix commit names the requirement it restores or adds one
// `--commits A..B` MUST refuse each commit whose subject starts `fix:` or `fix(<scope>):` when its message names
// no known requirement ID and its change adds no `Requirement:` line. Every other commit passes.
// Scenario: WHEN a fix commit says "Restores CARD-3" THEN it passes.
// Scenario: WHEN a fix commit names no ID and adds no requirement THEN the check names the commit and how to fix it.
// Relied on: REQ-3 a fix commit names its requirement or adds one
//
// Requirement: REQ-5 The JSON is the CLI envelope, of every requirement or the one ID names
// `--json` SHALL print the envelope of cli/CONTRACT.md: `data.requirements` holds each requirement's id, name, file,
// line, status, tests, the tests its `Relied on` lines name, its proofs and its block text, and `data.counts` the
// count of each status. `--json <ID>` SHALL hold that one requirement, and MUST exit 2 when no requirement has it.
// Scenario: WHEN every requirement holds THEN the envelope says ok with exit 0 and counts each status.
// Scenario: WHEN `--json` names an ID no requirement has THEN it exits 2 with no data.
// Relied on: REQ-5 json is the cli envelope and an ID picks one

import (
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf16"
)

var idPattern = regexp.MustCompile(`^[A-Z][A-Z0-9]*-\d+$`)
var shellSafe = regexp.MustCompile(`^[\w@%+=:,./-]+$`)
var statuses = []string{"ok", "missing", "unmarked", "planned", "stated"}

func quote(s string) string {
	if shellSafe.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'"
}

func edit(file string, line int) string {
	return fmt.Sprintf(`"${EDITOR:-vi}" +%d %s`, line, quote(file))
}

type options struct {
	help, check, json, tighten bool
	id, commits, root          string
}

func parse(args []string) (options, string) {
	var o options
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch a {
		case "--help", "-h":
			o.help = true
		case "--check":
			o.check = true
		case "--tighten":
			o.tighten = true
		case "--json":
			o.json = true
			if i+1 < len(args) && idPattern.MatchString(args[i+1]) {
				i++
				o.id = args[i]
			}
		case "--commits", "--root":
			if i+1 == len(args) || args[i+1] == "" || strings.HasPrefix(args[i+1], "--") {
				if a == "--commits" {
					return o, "--commits needs a range, A..B"
				}
				return o, "--root needs a folder"
			}
			i++
			if a == "--commits" {
				o.commits = args[i]
			} else {
				o.root = args[i]
			}
		default:
			return o, "unknown argument " + a
		}
	}
	return o, ""
}

type problem struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Fix     string `json:"fix"`
}

type source struct {
	Path   string `json:"source"`
	ReadAt string `json:"readAt"`
}

type envelope struct {
	Verb    string    `json:"verb"`
	Exit    int       `json:"exit"`
	OK      bool      `json:"ok"`
	Data    any       `json:"data"`
	Errors  []problem `json:"errors"`
	Sources []source  `json:"sources"`
}

type report struct {
	Requirements []row         `json:"requirements"`
	Counts       object[int]   `json:"counts"`
	Checks       []checkReport `json:"checks"`
}

type tree struct {
	root, area string
	texts      map[string]string
}

func isArea(s string) bool { return s == "jstack" || s == "kitchen" }

func checkout(root string) string {
	for _, area := range []string{"jstack", "kitchen"} {
		if _, err := os.Stat(filepath.Join(root, area, "invariants")); err == nil {
			return area
		}
		if _, err := os.Stat(filepath.Join(root, area, "invariants-baseline.json")); err == nil {
			return area
		}
	}
	return ""
}

func locate(override string) (tree, error) {
	var t tree
	exe, err := os.Executable()
	if err != nil {
		return t, err
	}
	for d := filepath.Dir(exe); d != filepath.Dir(d); d = filepath.Dir(d) {
		parent := filepath.Dir(d)
		if filepath.Base(d) == "jstack-bin" && filepath.Base(parent) == ".scratch" {
			t.root = filepath.Dir(parent)
			t.area = checkout(t.root)
			break
		}
		if filepath.Base(d) == "invariants" && isArea(filepath.Base(parent)) {
			t.root, t.area = filepath.Dir(parent), filepath.Base(parent)
			break
		}
	}
	if override != "" {
		t.root, err = filepath.Abs(override)
		if err != nil {
			return t, err
		}
		if area := checkout(t.root); area != "" {
			t.area = area
		}
	} else if t.root == "" {
		t.root, err = os.Getwd()
		if err != nil {
			return t, err
		}
		for d := t.root; ; d = filepath.Dir(d) {
			if area := checkout(d); area != "" {
				t.root, t.area = d, area
				break
			}
			if d == filepath.Dir(d) {
				break
			}
		}
	}
	if t.area == "" {
		t.area = "jstack"
	}
	t.texts = make(map[string]string)
	return t, nil
}

func (t tree) command() string { return t.area + "/invariants/invariants" }

func (t tree) path(rel string) string { return filepath.Join(t.root, filepath.FromSlash(rel)) }

var fixSubject = regexp.MustCompile(`^fix(\([^)]*\))?!?:`)

func (t tree) git(args ...string) (string, error) {
	out, err := exec.Command("git", append([]string{"-C", t.root}, args...)...).Output()
	if e, ok := err.(*exec.ExitError); ok && len(e.Stderr) > 0 {
		err = fmt.Errorf("%s", strings.TrimSpace(string(e.Stderr)))
	}
	return string(out), err
}

func (t tree) fixErrors(commitRange string, known map[string]*requirement) ([]problem, error) {
	head, err := t.git("rev-parse", "HEAD")
	if err != nil {
		return nil, err
	}
	log, err := t.git("log", "--format=%H%x00%B%x01", commitRange)
	if err != nil {
		return nil, err
	}
	var errors []problem
commits:
	for _, entry := range strings.Split(log, "\x01") {
		sha, body, ok := strings.Cut(strings.TrimLeft(entry, "\n"), "\x00")
		if !ok || !fixSubject.MatchString(body) {
			continue
		}
		for _, id := range idsIn(body, false) {
			if known[id] != nil {
				continue commits
			}
		}
		diff, err := t.git("show", "--format=", "-U0", sha)
		if err != nil {
			return nil, err
		}
		for _, line := range strings.Split(diff, "\n") {
			if strings.HasPrefix(line, "+") && !strings.HasPrefix(line, "+++") {
				text, _ := strip(line[1:], false)
				if declaration.MatchString(text) {
					continue commits
				}
			}
		}
		subject, _, _ := strings.Cut(body, "\n")
		fix := "git rebase -i " + sha[:8] + "~1"
		if sha == strings.TrimSpace(head) {
			fix = "git commit --amend"
		}
		errors = append(errors, problem{"fix-names-nothing", fmt.Sprintf("%s %s: a fix names the requirement it restores. Put its ID in the message (\"Restores CARD-3: ...\"), or add the missing Requirement block and its test in the same commit. `%s` lists the IDs. A fix that restores nothing a requirement states is a bandaid: find the rule it breaks.", sha[:8], subject, t.command()), fix})
	}
	return errors, nil
}

func (t tree) run(o options) (envelope, []string, error) {
	e := envelope{Verb: "invariants"}
	addSource := func(p string) {
		e.Sources = append(e.Sources, source{p, time.Now().UTC().Format("2006-01-02T15:04:05+00:00")})
	}
	fail := func(p problem) (envelope, []string, error) {
		e.Exit, e.Errors = 2, []problem{p}
		return e, nil, nil
	}
	addSource(t.root)
	baselinePath := t.area + "/invariants-baseline.json"
	const resultsPath = ".scratch/formal/results.json"
	var baseline object[rawJSON]
	var checks []check
	var base object[object[int]]
	var results map[string]rawJSON
	readBase, err := loadJSON(t.path(baselinePath), &baseline)
	if err == nil {
		checks, base, err = baselineChecks(baseline)
	}
	var readResults bool
	if err == nil {
		readResults, err = loadJSON(t.path(resultsPath), &results)
	}
	if err != nil {
		return fail(problem{"bad-baseline", fmt.Sprintf("cannot read %s or %s: %s", baselinePath, resultsPath, err),
			`bun --no-install --no-env-file -e 'JSON.parse(require("fs").readFileSync(process.argv.at(-1)))' ` + quote(baselinePath)})
	}
	if readBase {
		addSource(t.path(baselinePath))
	}
	if readResults {
		addSource(t.path(resultsPath))
	}
	files, err := t.walk()
	if err != nil {
		return e, nil, err
	}
	copied, err := t.copiedFiles()
	if err != nil {
		return e, nil, err
	}
	t.countSources(checks, files, copied)
	if o.tighten {
		said, err := tighten(t.path(baselinePath), baseline, base, checks)
		e.OK = true
		e.Data = struct {
			Baseline string   `json:"baseline"`
			Said     []string `json:"said"`
		}{baselinePath, said}
		return e, append(said, "tightened "+baselinePath), err
	}
	known, ordered, errors := t.requirements(files)
	rows, rowErrors := t.rows(ordered, files, copied, results)
	e.Errors = append(errors, rowErrors...)
	checksReport, sourceErrors, loose := t.sourceReport(checks, base, baselinePath)
	e.Errors = append(e.Errors, sourceErrors...)
	if o.commits != "" {
		fixes, err := t.fixErrors(o.commits, known)
		if err != nil {
			return fail(problem{"bad-range", fmt.Sprintf("cannot read the commits %s: %s", o.commits, err), "git -C " + quote(t.root) + " log --oneline " + quote(o.commits)})
		}
		e.Errors = append(e.Errors, fixes...)
		addSource("git log " + o.commits)
	}
	tally := make(object[int], len(statuses))
	for i, s := range statuses {
		tally[i].key = s
	}
	for _, r := range rows {
		for i := range tally {
			if tally[i].key == r.Status {
				tally[i].value++
				break
			}
		}
	}
	if o.id != "" {
		if known[o.id] == nil {
			return fail(problem{"no-such-requirement", "no requirement has the ID " + o.id, t.command()})
		}
		for i := range rows {
			if rows[i].ID == o.id {
				rows = rows[i : i+1]
				break
			}
		}
	}
	if len(e.Errors) != 0 {
		e.Exit = 1
	}
	e.OK, e.Data = e.Exit == 0, report{rows, tally, checksReport}
	return e, loose, nil
}

func printTable(data report, loose []string, command string) {
	width := 2
	for _, r := range data.Requirements {
		width = max(width, len(r.ID))
	}
	for _, r := range data.Requirements {
		name := utf16.Encode([]rune(r.Name))
		name = name[:min(len(name), 60)]
		fmt.Printf("%-*s  %-8s  %s%s  %s:%d\n", width, r.ID, r.Status, string(utf16.Decode(name)), strings.Repeat(" ", 60-len(name)), r.File, r.Line)
	}
	var counts []string
	for _, s := range data.Counts {
		if s.value != 0 {
			counts = append(counts, fmt.Sprintf("%d %s", s.value, s.key))
		}
	}
	if len(counts) == 0 {
		counts = append(counts, "none")
	}
	fmt.Printf("\n%d requirements: %s\n", len(data.Requirements), strings.Join(counts, ", "))
	for _, l := range loose {
		fmt.Printf("lower the baseline (%s --tighten): %s\n", command, l)
	}
}

func main() {
	o, bad := parse(os.Args[1:])
	t, err := locate(o.root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	usage := "usage: " + t.command() + " [--check] [--json [ID]] [--commits A..B] [--tighten] [--root DIR]\n"
	if bad != "" {
		fmt.Fprintf(os.Stderr, "%s\n%s", bad, usage)
		os.Exit(2)
	}
	if o.help {
		fmt.Print(usage)
		return
	}
	e, loose, err := t.run(o)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if o.json {
		if err := json.MarshalWrite(os.Stdout, e, jsontext.WithIndent("  ")); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		fmt.Println()
	} else {
		if o.tighten {
			for _, l := range loose {
				fmt.Println(l)
			}
		} else if data, ok := e.Data.(report); ok && !o.check {
			printTable(data, loose, t.command())
		}
		for _, p := range e.Errors {
			fmt.Fprintf(os.Stderr, "%s: %s\n  fix: %s\n", p.Code, p.Message, p.Fix)
		}
	}
	os.Exit(e.Exit)
}
