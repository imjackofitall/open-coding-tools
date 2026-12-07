package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const integrationDisplay = "jstack/dashboard"
const integrationNoTests = "kitchen.config has no [tests] command, so integrate has nothing to test a plate with before it lands"
const integrationUsage = "usage: jstack integrate [--keep-open] [--no-rebuild] [--push FILE] [--trail FILE] [--tell AGENT] [--dry-run] [--json] SLICE"

// A bound kitchen lands through its managed route, and that route only arrives at level 3.
const integrationBoundReplacement = "use land, from jstack level 3; a bound kitchen lands nothing before level 3"
const integrationTries = 3

var integrationSurfaces = []string{integrationDisplay + "/modules", integrationDisplay + "/app", integrationDisplay + "/core/ui", "app", "core/ui", "packages/design", "docs"}
var integrationRecords = []string{"work", "plans", ".plans"}
var integrationGitdir = regexp.MustCompile(`(?m)^gitdir: (.+)$`)
var integrationTrailEscape = strings.NewReplacer("\\", `\\`, "\t", `\t`, "\n", `\n`, "\r", `\r`)
var psLine = regexp.MustCompile(`^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+(.*)$`)

type proc struct {
	pid     int
	started time.Time
	args    string
}

func processes() ([]proc, error) {
	cmd := exec.Command("ps", "-ww", "-axo", "pid=,lstart=,args=")
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, err := cmd.Output()
	if err != nil {
		if e, ok := err.(*exec.ExitError); ok {
			return nil, fmt.Errorf("ps failed: %s", strings.TrimSpace(string(e.Stderr)))
		}
		return nil, fmt.Errorf("ps failed: %w", err)
	}
	var procs []proc
	for line := range strings.SplitSeq(string(out), "\n") {
		if m := psLine.FindStringSubmatch(line); m != nil {
			started, err := time.ParseInLocation("Mon Jan _2 15:04:05 2006", m[2], time.Local)
			if err == nil {
				pid, _ := strconv.Atoi(m[1])
				procs = append(procs, proc{pid, started, m[3]})
			}
		}
	}
	return procs, nil
}

type integrationArgs struct {
	slice, trail, tell, push                string
	trailSet, tellSet                       bool
	keepOpen, dryRun, noRebuild, json, help bool
}

type integrationPushSubmodule struct {
	Path   string `json:"path"`
	Remote string `json:"remote"`
	URL    string `json:"url"`
	Ref    string `json:"ref"`
	Commit string `json:"commit"`
}

// The push the chef signed with jstack sign push. integrate pushes this and nothing else: URL is the remote's one
// push URL, which integrate pushes to, so the remote's configuration cannot widen it.
type integrationPushRequest struct {
	Remote     string                     `json:"remote"`
	URL        string                     `json:"url"`
	Ref        string                     `json:"ref"`
	Commit     string                     `json:"commit"`
	Submodules []integrationPushSubmodule `json:"submodules"`
}

// What integrate pushed. RecordsLocal says the records commit integrate made after landing stays local, since main's
// pushed commit must be the one the chef signed.
type integrationPushed struct {
	Pushed       bool                       `json:"pushed"`
	Remote       string                     `json:"remote"`
	URL          string                     `json:"url"`
	Ref          string                     `json:"ref"`
	Commit       string                     `json:"commit"`
	Operation    string                     `json:"operation"`
	Submodules   []integrationPushSubmodule `json:"submodules"`
	RecordsLocal bool                       `json:"recordsLocal"`
	// The push's operation record: its folder, its broker-wide ID and the signed envelope it holds.
	records, id string
	envelope    json.RawMessage
}

// The push's own operation record in .git/jstack/operations, one file per broker-wide ID `<destination>/chef/<op>`:
// the signed envelope, and whether the push started, reached the remote (pushed) or may have been cut short
// (interrupted). RemoteRef is what the remote's ref held when read back.
type integrationPushRecord struct {
	ID        string          `json:"id"`
	Envelope  json.RawMessage `json:"envelope"`
	State     string          `json:"state"`
	RemoteRef string          `json:"remoteRef,omitempty"`
}

// The record's file name, as jstack names every operation record (opFile in jstack/cli/go/operation.go).
func integrationPushRecordFile(id string) string {
	sum := sha256.Sum256([]byte(id))
	return hex.EncodeToString(sum[:]) + ".json"
}

// The destination jstack sign push signs for this checkout: `unbound.` and the first 16 hex of its code identity, as
// kitchenID and codeIdentity in jstack/cli/go/operation.go work them out from the main checkout's .git folder.
func integrationDestination(root string) (string, error) {
	real, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", err
	}
	common := filepath.Join(real, ".git")
	info, err := os.Lstat(common)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("%s is not a Git folder", common)
	}
	stat := info.Sys().(*syscall.Stat_t)
	sum := sha256.Sum256(fmt.Appendf(nil, "%s\x00%d\x00%d", common, uint64(stat.Dev), uint64(stat.Ino)))
	return "unbound." + hex.EncodeToString(sum[:])[:16], nil
}

type integrationTests struct {
	At      string   `json:"at"`
	Passed  int      `json:"passed"`
	Failed  []string `json:"failed"`
	Runs    int      `json:"runs"`
	Command string   `json:"command"`
}

// Field order is the JSON key order: Bun's JSON.stringify keeps insertion order, where a Go map sorts keys.
type integrationLand struct {
	Slice      string          `json:"slice"`
	Branch     string          `json:"branch"`
	From       string          `json:"from"`
	To         string          `json:"to"`
	Commits    int             `json:"commits"`
	Submodules json.RawMessage `json:"submodules"`
}

type integrationDryRun struct {
	Slice  string   `json:"slice"`
	DryRun bool     `json:"dryRun"`
	Steps  []string `json:"steps"`
	Tell   any      `json:"tell"`
}

type integrationSoFar struct {
	Slice  string            `json:"slice"`
	Merged bool              `json:"merged"`
	Tests  *integrationTests `json:"tests"`
	Tries  int               `json:"tries"`
}

type integrationDone struct {
	Slice    string              `json:"slice"`
	Merged   bool                `json:"merged"`
	Tries    int                 `json:"tries"`
	Tests    *integrationTests   `json:"tests"`
	Land     integrationLand     `json:"land"`
	Pushed   bool                `json:"pushed"`
	Remote   string              `json:"remote"`
	Push     *integrationPushed  `json:"push"`
	Rebuilt  *integrationRebuild `json:"rebuilt"`
	Closed   []string            `json:"closed"`
	Done     bool                `json:"done"`
	KeptOpen bool                `json:"keptOpen"`
	Trail    string              `json:"trail"`
	Records  []string            `json:"records"`
	Local    []string            `json:"local"`
	Tasted   bool                `json:"tasted"`
	Note     any                 `json:"note"`
	Tell     any                 `json:"tell"`
}

func integrationSay(line string)         { fmt.Fprintln(os.Stderr, line) }
func integrationNow() string             { return time.Now().UTC().Format("2006-01-02T15:04:05+00:00") }
func integrationShort(ref string) string { return ref[:min(len(ref), 12)] }
func integrationDefault(value, fallback string) string {
	if value != "" {
		return value
	}
	return fallback
}
func integrationScript(root string) string {
	return filepath.Clean(filepath.Join(filepath.Dir(frameworkFile(root, "bridge.ts")), "../../cli/jstack.ts"))
}
func integrationAncestor(root, x, y string) bool {
	return git(root, "merge-base", "--is-ancestor", x, y).code == 0
}
func integrationPaths(root, rangeSpec string) []string {
	return paths(git(root, "diff", "--name-only", "-z", "--no-renames", rangeSpec).stdout)
}
func integrationStale(mainPaths, slicePaths []string) []string {
	own := make(map[string]bool, len(slicePaths))
	for _, path := range slicePaths {
		own[path] = true
	}
	var stale []string
	for _, path := range mainPaths {
		if own[path] || len(overlaps(integrationRecords, []string{path})) == 0 {
			stale = append(stale, path)
		}
	}
	return stale
}

func integrationCurrentTrail(root, dir string) string {
	if dir == "" {
		return ""
	}
	entries, _ := os.ReadDir(filepath.Join(root, dir))
	var newest time.Time
	var name string
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".tsv") {
			continue
		}
		st, err := os.Stat(filepath.Join(root, dir, entry.Name()))
		if err == nil && (name == "" || st.ModTime().After(newest)) {
			name, newest = entry.Name(), st.ModTime()
		}
	}
	if name == "" {
		return ""
	}
	return filepath.Join(dir, name)
}

func integrationAppend(file, line string) error {
	if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
		return err
	}
	f, err := os.OpenFile(file, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0666)
	if err != nil {
		return err
	}
	_, err = io.WriteString(f, line+"\n")
	return errors.Join(err, f.Close())
}

func integrationTrail(file string, row []string) error {
	// Publish a complete header before either this process or a concurrent writer can append a row.
	if !exists(file) {
		dir := filepath.Dir(file)
		if err := os.MkdirAll(dir, 0755); err != nil {
			return err
		}
		tmp, err := os.CreateTemp(dir, ".trail-*")
		if err != nil {
			return err
		}
		defer os.Remove(tmp.Name())
		_, err = io.WriteString(tmp, "ts\tphase\tdecision\twhy\tevidence\tresult\tslice\n")
		if err = errors.Join(err, tmp.Chmod(0644), tmp.Close()); err != nil {
			return err
		}
		if err := os.Link(tmp.Name(), file); err != nil && !errors.Is(err, fs.ErrExist) {
			return err
		}
	}
	var line strings.Builder
	line.WriteString(integrationNow())
	for _, field := range row {
		line.WriteByte('\t')
		integrationTrailEscape.WriteString(&line, field)
	}
	return integrationAppend(file, line.String())
}

func integrationMerge(root, dir string, args ...string) result {
	noRecurse := func(dir string, args ...string) result {
		return git(dir, append([]string{"-c", "submodule.recurse=false"}, args...)...)
	}
	unset := func() {
		for _, entry := range paths(noRecurse(root, "ls-files", "-z", "--stage").stdout) {
			meta, path, found := strings.Cut(entry, "\t")
			if !found || !strings.HasPrefix(meta, "160000 ") {
				continue
			}
			sub := filepath.Join(root, path)
			dotgit := filepath.Join(sub, ".git")
			st, err := os.Stat(dotgit)
			if err != nil || !st.Mode().IsRegular() {
				continue
			}
			m := integrationGitdir.FindStringSubmatch(read(dotgit))
			if m == nil {
				continue
			}
			gitdir := strings.TrimSpace(m[1])
			if !filepath.IsAbs(gitdir) {
				gitdir = filepath.Join(sub, gitdir)
			}
			gitdir, err = filepath.EvalSymlinks(gitdir)
			if err != nil {
				continue
			}
			cfg := filepath.Join(gitdir, "config")
			got := noRecurse(root, "config", "-f", cfg, "--get", "core.worktree")
			if got.code != 0 {
				continue
			}
			noRecurse(root, "config", "-f", cfg, "--unset", "core.worktree")
			worktree := strings.TrimSpace(got.stdout)
			actual := worktree
			if !filepath.IsAbs(actual) {
				actual = filepath.Join(gitdir, actual)
			}
			if actual != sub {
				integrationSay(fmt.Sprintf("jstack: %s's core.worktree pointed at %s; unset, so git finds %s from its .git file", path, worktree, path))
			}
		}
	}
	unset()
	defer unset()
	return noRecurse(dir, args...)
}

func integrationEmit(a integrationArgs, at string, exit int, data any, issues []issue) int {
	if issues == nil {
		issues = []issue{}
	}
	if a.json {
		type source struct {
			Source string `json:"source"`
			ReadAt string `json:"readAt"`
		}
		e := json.NewEncoder(os.Stdout)
		e.SetEscapeHTML(false)
		e.SetIndent("", "  ")
		_ = e.Encode(struct {
			Verb    string   `json:"verb"`
			Exit    int      `json:"exit"`
			OK      bool     `json:"ok"`
			Data    any      `json:"data"`
			Errors  []issue  `json:"errors"`
			Sources []source `json:"sources"`
		}{"integrate", exit, exit == 0, data, issues, []source{{"git worktree list", at}}})
	} else {
		integrationPrint(a, data)
		for _, e := range issues {
			integrationSay(fmt.Sprintf("%s: %s\n  fix: %s", e.Code, e.Message, e.Fix))
		}
	}
	return exit
}

// A receipt replaces only its exact command. Missing or unreadable evidence leaves the clean-worktree check in place.
type integrationReceipt struct {
	Commit, Tree, Command, Inputs, Log, LogSha256, By, At string
	Card, Item                                            json.RawMessage
	Toolchain                                             struct{ Bun, Go string }
	Exit                                                  *int
}

func receiptCook(s stationInfo, author string) bool {
	for _, cook := range s.History {
		if reviewCook(author, cook) {
			return true
		}
	}
	return reviewCook(author, s.Holder)
}

func receiptFingerprint(root, head string) (tree, inputs, bun, goVersion string) {
	t := git(root, "rev-parse", "--verify", head+"^{tree}")
	g := run(root, integrationDefault(os.Getenv("GO"), "go"), "version")
	b := run(root, bunExecutable(), "--version")
	if t.code != 0 || g.code != 0 || b.code != 0 {
		return
	}
	tree, bun, goVersion = strings.TrimSpace(t.stdout), strings.TrimSpace(b.stdout), strings.TrimSpace(g.stdout)
	lock := git(root, "show", head+":bun.lock").stdout
	inputs = fmt.Sprintf("%x", sha256.Sum256([]byte(tree+"\x00"+lock+"\x00"+bun+"\x00"+goVersion)))
	return
}

func integrationReceipts(root, head string, s stationInfo) []integrationReceipt {
	file := filepath.Join(root, orch, "receipts", head+".jsonl")
	if stat, err := os.Stat(file); err != nil || !stat.Mode().IsRegular() {
		return nil
	}
	body, err := os.ReadFile(file)
	if err != nil {
		return nil
	}
	tree, inputs, bun, goVersion := receiptFingerprint(root, head)
	if tree == "" || bun == "" || goVersion == "" {
		return nil
	}
	var rows []integrationReceipt
	for line := range strings.SplitSeq(string(body), "\n") {
		var r integrationReceipt
		if json.Unmarshal([]byte(line), &r) != nil || r.Exit == nil || *r.Exit != 0 ||
			r.Commit != head || r.Tree != tree || r.Inputs != inputs || r.Toolchain.Bun != bun || r.Toolchain.Go != goVersion ||
			strings.TrimSpace(r.By) == "" || strings.ContainsAny(r.By, "\r\n") || strings.TrimSpace(r.At) == "" || receiptCook(s, r.By) {
			continue
		}
		rows = append(rows, r)
	}
	return rows
}

func integrationReceiptLog(root string, rows []integrationReceipt, card, item, command string) (integrationReceipt, []byte) {
	key := func(value string) string {
		if value == "" {
			return "null"
		}
		return strconv.Quote(value)
	}
	cardKey, itemKey := key(card), key(item)
	for _, r := range rows {
		if string(r.Card) != cardKey || string(r.Item) != itemKey || r.Command != command ||
			!filepath.IsLocal(r.Log) || strings.ContainsAny(r.Log, "\r\n") {
			continue
		}
		file, err := filepath.EvalSymlinks(filepath.Join(root, r.Log))
		if err != nil {
			continue
		}
		rel, err := filepath.Rel(root, file)
		if err != nil || !filepath.IsLocal(rel) {
			continue
		}
		if stat, err := os.Stat(file); err != nil || !stat.Mode().IsRegular() {
			continue
		}
		if log, err := os.ReadFile(file); err == nil && fmt.Sprintf("%x", sha256.Sum256(log)) == r.LogSha256 {
			return r, log
		}
	}
	return integrationReceipt{}, nil
}

func integrate(args []string) int {
	return integrateWithFence(args, installedLegacyLanding)
}

func integrateWithFence(args []string, fence func(root, slice string) (string, error)) int {
	a, ok := integrationParse(args)
	if !ok {
		return 2
	}
	if a.help {
		return 0
	}
	at := integrationNow()
	stop := func(exit int, code, message, fix string, data any) int {
		return integrationEmit(a, at, exit, data, []issue{{Code: code, Message: message, Fix: fix}})
	}
	cwd, err := os.Getwd()
	if err != nil {
		return stop(2, "no-kitchen", err.Error(), "run from the kitchen", nil)
	}
	root, err := mainRoot(cwd)
	if err != nil {
		return stop(2, "no-kitchen", err.Error(), "run from the kitchen", nil)
	}
	common := strings.TrimSpace(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout)
	var refused refusal
	if errors.As(legacyRouteRefusal(common, "integrate", integrationBoundReplacement), &refused) {
		return stop(3, refused.Code, refused.Message, refused.Fix, nil)
	}
	// integrate writes the in-repo board's trail and records, so it holds the old source lock shared from here to its
	// last effect: a switching kitchen refuses it (cutover), and the cutover's fence waits for it to finish.
	release, err := oldSourceHold(common, "integrate")
	if errors.As(err, &refused) {
		return stop(3, refused.Code, refused.Message, refused.Fix, nil)
	} else if err != nil {
		return stop(2, "old-source-lock", err.Error(), "check "+filepath.Join(common, "jstack"), nil)
	}
	defer release()
	var cfg kitchenConfig
	if !a.dryRun {
		refusal, err := fence(root, a.slice)
		if err != nil {
			refusal = "Legacy landing cannot prove an unmanaged destination from the host inventory: " + err.Error()
		}
		if refusal != "" {
			return stop(3, "managed-destination", refusal, "check the host destination registration", nil)
		}
		cfg = config(root)
	}
	// A push that may have started is never pushed again: a repeat of its operation answers from its record.
	if a.push != "" && !a.dryRun {
		record, e := integrationPushAnswer(root, common, a.push)
		if e != nil {
			return integrationEmit(a, at, 3, nil, []issue{*e})
		}
		if record != nil {
			integrationSay("push    " + record.ID + " is " + record.State + " by its record, so nothing lands or pushes again")
			if record.State != "pushed" {
				return integrationEmit(a, at, 1, *record, []issue{{Code: "push-interrupted", Message: "the signed push " + record.ID + " started but the remote's ref holds " + integrationDefault(record.RemoteRef, "nothing") + ", not the signed commit; it is never pushed again", Fix: "jstack sign push with a new --operation ID once the chef has checked the remote"}})
			}
			return integrationEmit(a, at, 0, *record, nil)
		}
	}
	sliceStation := func() (stationInfo, bool) {
		for _, s := range stationList(root, a.slice) {
			if s.Slice == a.slice {
				return s, true
			}
		}
		return stationInfo{}, false
	}
	s, found := sliceStation()
	if !found {
		return stop(2, "no-station", "there is no station "+a.slice, "jstack station list", nil)
	}
	dir := filepath.Join(root, s.Path)
	if a.dryRun {
		cfg = config(root)
	}
	command := cfg.tests
	trail := a.trail
	if !a.trailSet {
		trail = integrationCurrentTrail(root, cfg.trail)
	}
	var tell any
	if a.tellSet {
		tell = a.tell
	}
	if a.dryRun {
		trailLabel := trail
		if !a.trailSet && trail == "" {
			trailLabel = "<no trail: pass --trail>"
		}
		return integrationEmit(a, at, 0, integrationDryRun{a.slice, true, integrationSteps(a, command, trailLabel, cfg.rebuild), tell}, nil)
	}
	noTests := func() int {
		return stop(2, "no-tests", integrationNoTests, `add to `+filepath.Join(root, "kitchen.config")+`: [tests] then command = "<the command that runs this kitchen's tests>"`, nil)
	}
	if command == "" {
		return noTests()
	}
	if trail == "" {
		return stop(2, "no-trail", "kitchen.config's [paths.shared] trail folder has no .tsv", "jstack integrate "+a.slice+" --trail <file>", nil)
	}
	// The signed push is checked before anything changes, so a push the chef did not sign lands nothing.
	var push *integrationPushed
	if a.push != "" {
		var e *issue
		if push, e = integrationVerifyPush(root, common, a.push, s.Head, time.Now()); e != nil {
			return integrationEmit(a, at, 3, nil, []issue{*e})
		}
	}
	cardID := s.Card
	if cardID == "" {
		cardID = integrateCard(root, a.slice)
	}
	lastLane, testedChecks := "", ""
	head := s.Head
	reviewed, merged := false, false
	var tests *integrationTests
	var land integrationLand
	var receiptAuthors []string
	tries := 0
	data := func() integrationSoFar {
		return integrationSoFar{a.slice, merged, tests, tries}
	}
	for {
		tries++
		var stale []string
		mainHead := strings.TrimSpace(git(root, "rev-parse", "main").stdout)
		slicePaths := integrationPaths(root, mainHead+"..."+head)
		if !integrationAncestor(root, mainHead, head) {
			if push != nil {
				return stop(3, "push-commit", fmt.Sprintf("main moved to %s, so landing %s needs a merge and main would not be the signed %s", integrationShort(mainHead), a.slice, integrationShort(push.Commit)), "jstack sign push for the new head once the cook merges main in", data())
			}
			dirty := len(integrationLines(git(dir, "status", "--porcelain").stdout, ""))
			if dirty != 0 {
				return stop(3, "station-dirty", fmt.Sprintf("main has moved and %s has %d uncommitted changes, so main can't be merged in", s.Path, dirty), "git -C "+s.Path+" status --short", nil)
			}
			stale = integrationStale(integrationPaths(root, head+"..."+mainHead), slicePaths)
			integrationSay(fmt.Sprintf("merge   main into %s in %s", s.Branch, s.Path))
			if integrationMerge(root, dir, "merge", "--no-edit", mainHead).code != 0 {
				files := integrationLines(git(dir, "diff", "--name-only", "--diff-filter=U").stdout, "")
				integrationMerge(root, dir, "merge", "--abort")
				return stop(3, "merge-conflict", fmt.Sprintf("merging main into %s conflicts in %s; the merge is aborted", s.Branch, integrationDefault(strings.Join(files, ", "), "(git named no file)")), "git -C "+s.Path+" merge main  # the cook resolves it", nil)
			}
			before := head
			head = strings.TrimSpace(git(dir, "rev-parse", "HEAD").stdout)
			if len(stale) == 0 {
				stale = integrationStale(integrationPaths(root, before+".."+head), slicePaths)
			}
			merged = true
			raw := strings.Split(git(dir, "diff-tree", "-r", "-z", "--no-renames", before, head).stdout, "\x00")
			for i := 0; i+1 < len(raw); i += 2 {
				meta := strings.Fields(raw[i])
				sub := filepath.Join(s.Path, raw[i+1])
				if len(meta) < 4 || meta[1] != "160000" || !exists(filepath.Join(root, sub, ".git")) {
					continue
				}
				sha := meta[3]
				if ff := integrationMerge(root, filepath.Join(root, sub), "merge", "--ff-only", "--quiet", sha); ff.code != 0 {
					return stop(3, "merge-conflict", fmt.Sprintf("%s can't fast-forward to %s, the commit the merge of main names: %s", sub, integrationShort(sha), strings.TrimSpace(ff.stderr)), fmt.Sprintf("git -C %s merge %s  # the cook resolves it", sub, sha), nil)
				}
			}
		}
		if tries > 1 || merged {
			cfg = config(root)
			command = cfg.tests
			if command == "" {
				return noTests()
			}
		}
		visible := len(overlaps(integrationSurfaces, slicePaths)) != 0
		reviewed = cardID != "" || visible
		checkReview := func(s stationInfo) *issue {
			return integrationReview(root, a, s, head, trail, slicePaths, visible, &lastLane)
		}
		if reviewed {
			if e := checkReview(s); e != nil {
				return integrationEmit(a, at, 3, nil, []issue{*e})
			}
		}
		checks := []integrationCheck{}
		checkKeys := [][2]any{}
		if cardID != "" {
			shown, err := readIntegrationCard(root, cardID)
			if err != "" {
				return stop(3, "card-evidence", fmt.Sprintf("cannot read the launch card %s: %s", cardID, err), "restore "+cardID+" on the kitchen's board", nil)
			}
			checks = shown.Acceptance
			for _, c := range checks {
				checkKeys = append(checkKeys, [2]any{c.ID, c.Command})
			}
		}
		key, _ := json.Marshal(checkKeys)
		changed := tests != nil && (command != tests.Command || string(key) != testedChecks)
		if tests != nil && len(stale) == 0 && !changed {
			integrationSay("test    skipped: main's new commits touch only records, so the PASS at " + integrationShort(tests.At) + " holds")
		} else {
			if tests != nil {
				why := "main's new commits touch " + strings.Join(stale, ", ")
				if changed {
					why = "the required commands changed"
				}
				integrationSay("test    again: " + why)
			}
			rows := integrationReceipts(root, head, s)
			receiptAuthors = nil
			runCheck := func(card, item, command string) result {
				if receipt, log := integrationReceiptLog(root, rows, card, item, command); log != nil {
					receiptAuthors = append(receiptAuthors, receipt.By)
					integrationSay("receipt " + receipt.Log)
					return result{code: 0, stdout: string(log)}
				}
				return testAt(root, command, head)
			}
			if e := runIntegrationChecks(root, s.Slice, cardID, head, checks, true, func(check integrationCheck) result {
				return runCheck(cardID, check.ID, check.Command)
			}); e != nil {
				return stop(3, e.Code, e.Message, e.Fix, nil)
			}
			testedChecks = string(key)
			integrationSay(fmt.Sprintf("test    %s at %s", command, integrationShort(head)))
			r := runCheck("", "", command)
			output := r.output()
			failed := integrationLines(output, "FAIL ")
			integrationSay(integrationTrimEnd(output))
			runs := 1
			if tests != nil {
				runs += tests.Runs
			}
			tests = &integrationTests{At: head, Passed: len(integrationLines(output, "PASS ")), Failed: failed, Runs: runs, Command: command}
			if r.code != 0 || len(failed) != 0 {
				return stop(3, "tests-failed", fmt.Sprintf("%s at %s failed: %s", command, integrationShort(head), integrationDefault(strings.Join(failed, "; "), fmt.Sprintf("exit %d", r.code))), fmt.Sprintf("cd %s && %s  # the station is at %s", s.Path, command, integrationShort(head)), data())
			}
		}
		if reviewed || len(receiptAuthors) != 0 {
			latest, found := sliceStation()
			if !found {
				latest = s
			}
			if reviewed {
				if e := checkReview(latest); e != nil {
					return integrationEmit(a, at, 3, nil, []issue{*e})
				}
			}
			for _, by := range receiptAuthors {
				if receiptCook(latest, by) {
					return stop(3, "receipt-author", by+" held the lease after receipt checks began", "retry integrate to rerun that author's checks", data())
				}
			}
			s.History, s.Holder = latest.History, latest.Holder
		}
		label := a.slice
		if tries > 1 {
			label += fmt.Sprintf(" (try %d of %d)", tries, integrationTries)
		}
		integrationSay("land    " + label)
		landed := station(root, stationRequest{Verb: "land", Slice: a.slice, ExpectedHead: head})
		if len(landed.Data) != 0 && string(landed.Data) != "null" {
			decode(landed.Data, &land)
			break
		}
		if len(landed.Errors) == 0 || landed.Errors[0].Code != "not-current" || integrationAncestor(root, "main", head) {
			return integrationEmit(a, at, landed.Exit, data(), landed.Errors)
		}
		main := integrationShort(strings.TrimSpace(git(root, "rev-parse", "main").stdout))
		if tries == integrationTries {
			return stop(3, "main-kept-moving", fmt.Sprintf("main moved during each of %d tries to land %s, last to %s", integrationTries, a.slice, main), "jstack integrate "+a.slice+"  # once main is still", data())
		}
		integrationSay(fmt.Sprintf("main    moved to %s while %s was tested: merging it in again", main, a.slice))
	}
	d := integrationDone{Slice: a.slice, Merged: merged, Tries: tries, Tests: tests}
	issues := integrationFinish(root, a, s, cardID, land, tests, cfg, reviewed, trail, tell, push, &d)
	exit := 0
	if len(issues) != 0 {
		exit = 1
	}
	return integrationEmit(a, at, exit, d, issues)
}

func integrationLines(text, prefix string) []string {
	out := []string{}
	for _, line := range strings.Split(text, "\n") {
		if line != "" && strings.HasPrefix(line, prefix) {
			out = append(out, line)
		}
	}
	return out
}

func integrationTrimEnd(s string) string {
	return strings.TrimRight(s, "\t\n\v\f\r \u00a0\uFEFF\u2028\u2029")
}
func integrationPlural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

type integrationRebuild struct {
	Command any    `json:"command"`
	Result  string `json:"result"`
	Why     string `json:"why"`
}

func integrationRemote(root string) string {
	return integrationDefault(strings.TrimSpace(git(root, "config", "--get", "branch.main.remote").stdout), "origin")
}

// Checks the chef's signed push before anything changes: signed by the key in the main checkout's
// .git/jstack/owner.pub, for this checkout's destination, for main's remote, whose push URLs must be exactly the one
// URL signed, and refs/heads/main, and for the commit main holds once the slice's head lands as a fast-forward. Each
// submodule it names must be the gitlink that commit records, its remote likewise pushing to exactly its signed URL.
func integrationVerifyPush(root, common, file, head string, now time.Time) (*integrationPushed, *issue) {
	refused := func(code, message, fix string) (*integrationPushed, *issue) {
		return nil, &issue{Code: code, Message: message + ", so integrate lands and pushes nothing", Fix: fix}
	}
	const resign = "jstack sign push --remote R --ref REF --commit SHA --operation ID --owner ACCOUNT --out FILE"
	input, err := os.ReadFile(file)
	if err != nil {
		return refused("push-unsigned", "no signed push at "+file+": "+err.Error(), resign)
	}
	pub, err := os.ReadFile(filepath.Join(common, "jstack", "owner.pub"))
	key, kerr := hex.DecodeString(strings.TrimSpace(string(pub)))
	if err != nil || kerr != nil || len(key) != ed25519.PublicKeySize {
		return refused("push-signature", "the kitchen has no readable chef key in .git/jstack/owner.pub", "provision the chef's key with jstack dash key")
	}
	e, err := chefVerify(ed25519.PublicKey(key), input, "integrate push", now)
	var r refusal
	if errors.As(err, &r) && r.Code == "unsigned" {
		return refused("push-unsigned", file+" is not one signed chef envelope", resign)
	} else if err != nil {
		return refused("push-signature", err.Error(), resign)
	}
	destination, err := integrationDestination(root)
	if err != nil {
		return refused("push-signature", "cannot identify this checkout: "+err.Error(), resign)
	}
	if e.Destination != destination {
		return refused("push-signature", fmt.Sprintf("the push is signed for destination %q, not this checkout's %q", e.Destination, destination), resign+"  # in this checkout")
	}
	var p integrationPushRequest
	if err := strictDecode(e.Request, &p); err != nil {
		return refused("push-signature", "the signed request is not {remote, url, ref, commit, submodules}: "+err.Error(), resign)
	}
	if remote := integrationRemote(root); p.Remote != remote || p.Ref != "refs/heads/main" {
		return refused("push-remote", fmt.Sprintf("the push is signed for %s %s, but integrate publishes main to %s refs/heads/main", p.Remote, p.Ref, remote), resign)
	}
	if urls := integrationPushURLs(root, p.Remote); len(urls) != 1 || urls[0] != p.URL {
		return refused("push-remote", fmt.Sprintf("the push is signed for %s's one push URL %s, but it pushes to %s", p.Remote, p.URL, integrationDefault(strings.Join(urls, ", "), "nothing")), "git remote set-url --push "+p.Remote+" URL, then "+resign)
	}
	main := strings.TrimSpace(git(root, "rev-parse", "main").stdout)
	if p.Commit != head || !integrationAncestor(root, main, head) {
		return refused("push-commit", fmt.Sprintf("the push is signed for %s, but landing makes main %s (a fast-forward only if main %s is its ancestor)", integrationShort(p.Commit), integrationShort(head), integrationShort(main)), resign+"  # for the slice's head, once main is its ancestor")
	}
	for _, sub := range p.Submodules {
		meta, _, _ := strings.Cut(git(root, "ls-tree", p.Commit, "--", sub.Path).stdout, "\t")
		if fields := strings.Fields(meta); len(fields) != 3 || fields[0] != "160000" || fields[2] != sub.Commit {
			return refused("push-submodule", fmt.Sprintf("the push names %s at %s, which is not the gitlink %s records", sub.Path, integrationShort(sub.Commit), integrationShort(p.Commit)), resign)
		}
		if urls := integrationPushURLs(filepath.Join(root, sub.Path), sub.Remote); len(urls) != 1 || urls[0] != sub.URL {
			return refused("push-submodule", fmt.Sprintf("the push is signed for %s's %s at the one push URL %s, but it pushes to %s", sub.Path, sub.Remote, sub.URL, integrationDefault(strings.Join(urls, ", "), "nothing")), resign)
		}
	}
	if p.Submodules == nil {
		p.Submodules = []integrationPushSubmodule{}
	}
	var envelope bytes.Buffer
	if err := json.Compact(&envelope, input); err != nil {
		return refused("push-unsigned", file+" is not one signed chef envelope", resign)
	}
	return &integrationPushed{Remote: p.Remote, URL: p.URL, Ref: p.Ref, Commit: p.Commit, Operation: e.Operation, Submodules: p.Submodules,
		records: filepath.Join(common, "jstack", "operations"), id: destination + "/chef/" + e.Operation, envelope: envelope.Bytes()}, nil
}

// Every URL a push to remote in dir would reach, after pushurl and insteadOf rewriting.
func integrationPushURLs(dir, remote string) []string {
	return integrationLines(git(dir, "remote", "get-url", "--push", "--all", remote).stdout, "")
}

// The commit ref holds at url, read back after a push, or "" when it holds none or cannot be read.
func integrationRemoteRef(root, url, ref string) string {
	for _, line := range integrationLines(git(root, "ls-remote", url, ref).stdout, "") {
		if sha, name, _ := strings.Cut(line, "\t"); name == ref {
			return sha
		}
	}
	return ""
}

// The record of the push file's operation, or nil when it has none (or the file is no envelope, which verifying
// reports). A record holding another envelope is another request under the same ID and refuses. A record left
// started, by an integrate that stopped mid-push, is settled once by reading the remote's ref back: pushed when it
// holds the signed commit, interrupted otherwise. It is never pushed again.
func integrationPushAnswer(root, common, file string) (*integrationPushRecord, *issue) {
	input, err := os.ReadFile(file)
	var wire struct {
		Envelope struct {
			Operation string          `json:"operation"`
			Request   json.RawMessage `json:"request"`
		} `json:"envelope"`
	}
	var envelope bytes.Buffer
	if err != nil || json.Unmarshal(input, &wire) != nil || wire.Envelope.Operation == "" || json.Compact(&envelope, input) != nil {
		return nil, nil
	}
	destination, err := integrationDestination(root)
	if err != nil {
		return nil, nil
	}
	id := destination + "/chef/" + wire.Envelope.Operation
	dir := filepath.Join(common, "jstack", "operations")
	name := integrationPushRecordFile(id)
	data, err := os.ReadFile(filepath.Join(dir, name))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	var record integrationPushRecord
	if err != nil || json.Unmarshal(data, &record) != nil || record.ID != id {
		return nil, &issue{Code: "push-record", Message: "the record of the push " + id + " is unreadable, so integrate lands and pushes nothing", Fix: "inspect " + filepath.Join(dir, name)}
	}
	if string(record.Envelope) != envelope.String() {
		return nil, &issue{Code: "push-conflict", Message: "the operation " + id + " already holds another signed push, so integrate lands and pushes nothing", Fix: "jstack sign push with a new --operation ID"}
	}
	if record.State == "started" {
		var p integrationPushRequest
		if err := json.Unmarshal(wire.Envelope.Request, &p); err != nil {
			return nil, &issue{Code: "push-record", Message: "the push " + id + " names no remote ref to read back: " + err.Error(), Fix: "inspect " + filepath.Join(dir, name)}
		}
		record.RemoteRef = integrationRemoteRef(root, p.URL, p.Ref)
		record.State = "interrupted"
		if record.RemoteRef == p.Commit {
			record.State = "pushed"
		}
		if err := durableWrite(dir, name, record, false); err != nil {
			return nil, &issue{Code: "push-record", Message: "the push " + id + " is " + record.State + " but its record could not be updated: " + err.Error(), Fix: "check " + dir}
		}
	}
	return &record, nil
}

// Pushes exactly what the chef signed: each submodule it names, then main's commit, each as COMMIT:REF to its signed
// URL, so no remote configuration adds a URL or refspec, and with tags and submodule recursion off whatever the Git
// configuration says. The push's record is made durable as started first, and once the pushes end it records what
// the remote's ref holds: pushed, or interrupted. A failed push is reported and never retried.
func integrationPublish(root string, p *integrationPushed, issues *[]issue) bool {
	record := integrationPushRecord{ID: p.id, Envelope: p.envelope, State: "started"}
	name := integrationPushRecordFile(p.id)
	if err := durableWrite(p.records, name, record, true); err != nil {
		*issues = append(*issues, issue{Code: "push-record", Message: "the push " + p.id + " has no record of its own, so nothing is pushed: " + err.Error(), Fix: "check " + p.records})
		return false
	}
	push := func(dir, url, commit, ref string) result {
		return git(dir, "push", "--no-follow-tags", "--no-recurse-submodules", url, commit+":"+ref)
	}
	before := len(*issues)
	for _, sub := range p.Submodules {
		integrationSay(fmt.Sprintf("push    %s: %s %s:%s", sub.Path, sub.URL, integrationShort(sub.Commit), sub.Ref))
		if r := push(filepath.Join(root, sub.Path), sub.URL, sub.Commit, sub.Ref); r.code != 0 {
			*issues = append(*issues, issue{Code: "push-failed", Message: sub.Path + ": " + strings.TrimSpace(r.stderr), Fix: fmt.Sprintf("git -C %s push --no-follow-tags --no-recurse-submodules %s %s:%s", sub.Path, sub.URL, sub.Commit, sub.Ref)})
		}
	}
	fix := "git push --no-follow-tags --no-recurse-submodules " + p.URL + " " + p.Commit + ":" + p.Ref
	if len(*issues) != before {
		*issues = append(*issues, issue{Code: "push-skipped", Message: "main is not pushed: a submodule the chef signed did not push", Fix: fix + "  # once the submodule is pushed"})
	} else {
		integrationSay(fmt.Sprintf("push    %s %s:%s", p.URL, integrationShort(p.Commit), p.Ref))
		if r := push(root, p.URL, p.Commit, p.Ref); r.code != 0 {
			*issues = append(*issues, issue{Code: "push-failed", Message: strings.TrimSpace(r.stderr), Fix: fix})
		}
	}
	record.RemoteRef = integrationRemoteRef(root, p.URL, p.Ref)
	record.State = "interrupted"
	if record.RemoteRef == p.Commit {
		record.State = "pushed"
	}
	if err := durableWrite(p.records, name, record, false); err != nil {
		*issues = append(*issues, issue{Code: "push-record", Message: "the push " + p.id + " is " + record.State + " but its record could not be updated: " + err.Error(), Fix: "check " + p.records})
	}
	return record.State == "pushed" && len(*issues) == before
}

func integrationCanvasIssue(err error, what string, issues *[]issue) {
	if err == nil {
		return
	}
	var canvasErr *canvasError
	code := "canvas-call"
	if errors.As(err, &canvasErr) {
		code = canvasErr.code
	}
	if code == "no-canvas" {
		integrationSay("canvas  none here (no nodeterm), so nothing to do for " + what)
		return
	}
	*issues = append(*issues, issue{Code: code, Message: what + ": " + err.Error(), Fix: "run it again from a nodeterm agent node, or do it on the canvas"})
}

func integrationFinish(root string, a integrationArgs, s stationInfo, cardID string, land integrationLand, tests *integrationTests, cfg kitchenConfig, reviewed bool, trail string, tell any, push *integrationPushed, data *integrationDone) []issue {
	issues := []issue{}
	addIssue := func(code, message, fix string) {
		issues = append(issues, issue{Code: code, Message: message, Fix: fix})
	}
	landing := struct {
		Slice     string `json:"slice"`
		Card      string `json:"card,omitempty"`
		At        string `json:"at"`
		From      string `json:"from"`
		To        string `json:"to"`
		Head      string `json:"head"`
		Evidenced bool   `json:"evidenced,omitempty"`
	}{a.slice, cardID, integrationNow(), land.From, land.To, s.Head, reviewed}
	body, _ := json.Marshal(landing)
	if err := integrationAppend(filepath.Join(root, landingsFile), string(body)); err != nil {
		addIssue("landing-not-recorded", err.Error(), "record the landing in "+landingsFile)
	}
	// Verification can run after station done removes the lease.
	cooks := append([]string{}, s.History...)
	if s.Holder != "" {
		cooks = append(cooks, s.Holder)
	}
	lease, _ := json.Marshal(cooks)
	if err := integrationAppend(filepath.Join(root, orch, "landed-leases", land.To+".jsonl"), string(lease)); err != nil {
		addIssue("lease-not-recorded", err.Error(), "keep the station's lease history for "+land.To)
	}
	tasted := reviewed || integrationTasted(root, land.To, s.Head)
	if !tasted {
		integrationSay("taste   no taster's PASS names " + integrationShort(land.To) + " yet: untasted until one does")
	}
	remote := integrationRemote(root)
	pushed := false
	switch {
	case push == nil:
		integrationSay("push    none: no signed push (--push FILE), so the landing stays local")
	case land.To != push.Commit:
		addIssue("push-commit", fmt.Sprintf("main landed at %s, not the signed %s, so nothing is pushed", integrationShort(land.To), integrationShort(push.Commit)), "jstack sign push for "+land.To)
	default:
		remote = push.Remote
		pushed = integrationPublish(root, push, &issues)
		push.Pushed = pushed
	}
	var note any
	if pushed {
		subjects := integrationLines(git(root, "log", "--no-merges", "--reverse", "--format=%s", land.From+".."+land.To, "--", "jstack").stdout, "")
		if len(subjects) != 0 {
			note = fmt.Sprintf("From %s's executive chef: landed in jstack, %s, main %s, pushed to %s:\n- %s", filepath.Base(root), a.slice, integrationShort(land.To), remote, strings.Join(subjects, "\n- "))
		}
	}

	var rebuilt *integrationRebuild
	if len(overlaps([]string{integrationDisplay}, integrationPaths(root, land.From+".."+land.To))) != 0 {
		rebuilt = &integrationRebuild{Result: "skipped", Why: "kitchen.config has no [display] rebuild"}
		if cfg.rebuild != "" {
			rebuilt.Command = cfg.rebuild
		}
		switch {
		case a.noRebuild:
			rebuilt.Why = "--no-rebuild"
		case cfg.rebuild != "":
			integrationSay("rebuild " + cfg.rebuild)
			r := run(root, "bash", "-c", cfg.rebuild)
			if r.code == 0 {
				rebuilt.Result, rebuilt.Why = "done", integrationDisplay+"/ changed"
			} else {
				rebuilt.Result, rebuilt.Why = "failed", fmt.Sprintf("exit %d", r.code)
				lines := strings.Split(integrationTrimEnd(r.output()), "\n")
				tail := strings.Join(lines[max(0, len(lines)-20):], "\n")
				addIssue("rebuild-failed", fmt.Sprintf("the display's rebuild exited %d, so the chef's display still runs the old code:\n%s", r.code, tail), cfg.rebuild)
			}
		}
		integrationSay("rebuild " + rebuilt.Result + ": " + rebuilt.Why)
	}

	closed, done := []string{}, false
	if !a.keepOpen {
		ps, err := processes()
		var oldest *proc
		match := regexp.MustCompile(`(?:^|[\s@/])(?:sent|slices)/` + regexp.QuoteMeta(a.slice) + `\.md(?:\s|$)`)
		for i := range ps {
			if p := &ps[i]; match.MatchString(p.args) && (oldest == nil || p.started.Before(oldest.started)) {
				oldest = p
			}
		}
		fix := "jstack station done " + a.slice + "  # once it retires"
		switch {
		case err != nil:
			addIssue("processes-failed", err.Error(), fix)
		case oldest != nil:
			addIssue("cook-alive", fmt.Sprintf("%s's cook (pid %d) is still running, so its window and station stay", a.slice, oldest.pid), fix)
		default:
			ids, err := canvasCloseFor(root, a.slice)
			if err == nil && len(ids) > 0 {
				integrationSay("close   " + strings.Join(ids, ", "))
				_, err = canvasCall(root, "close", "--node="+strings.Join(ids, ","))
				if err == nil {
					closed = ids
				}
			}
			integrationCanvasIssue(err, "closing the cook's window", &issues)
			integrationSay("done    " + a.slice)
			d := station(root, stationRequest{Verb: "done", Slice: a.slice})
			done = d.Exit == 0
			issues = append(issues, d.Errors...)
		}
	}

	integrationSay("trail   " + trail)
	reason := "tests passed"
	if tests.Passed != 0 {
		reason = fmt.Sprintf("%d suites PASS", tests.Passed)
	}
	evidence := fmt.Sprintf("jstack integrate %s: %s..%s, %d commit%s; %s at %s", a.slice, integrationShort(land.From), integrationShort(land.To), land.Commits, integrationPlural(land.Commits), tests.Command, integrationShort(tests.At))
	verdict := "untasted"
	if tasted {
		verdict = "done"
	}
	if len(issues) != 0 {
		codes := make([]string, len(issues))
		for i, e := range issues {
			codes[i] = e.Code
		}
		evidence += "; issues: " + strings.Join(codes, ", ")
		verdict = "ISSUES"
	}
	if err := integrationTrail(filepath.Join(root, trail), []string{"integrate", "landed", reason + " at " + integrationShort(tests.At), evidence, verdict, a.slice}); err != nil {
		addIssue("trail-failed", err.Error(), "write the landing to "+trail)
	}
	records, local := integrationCommitRecords(root, a.slice, trail, cfg.private, &issues)
	if push != nil && len(records) != 0 {
		// The records commit moves main past the commit the chef signed, so it is never pushed.
		push.RecordsLocal = true
		integrationSay("records commit stays local: the chef signed only " + integrationShort(push.Commit))
	}
	const tidy = "tidying the canvas"
	if !canvasAvailable() {
		integrationCanvasIssue(&canvasError{code: "no-canvas"}, tidy, &issues)
	} else {
		integrationCanvasIssue(canvasTidyError(canvasTidy(root)), tidy, &issues)
	}
	data.Land, data.Pushed, data.Remote, data.Push, data.Rebuilt = land, pushed, remote, push, rebuilt
	data.Closed, data.Done, data.KeptOpen, data.Trail = closed, done, a.keepOpen, trail
	data.Records, data.Local, data.Tasted, data.Note, data.Tell = records, local, tasted, note, tell
	return issues
}

func integrationCommitRecords(root, slice, trail string, private []string, issues *[]issue) ([]string, []string) {
	privates := make([]string, len(private))
	for i, p := range private {
		if strings.HasPrefix(p, "./") {
			p = p[1:]
		}
		privates[i] = strings.Trim(p, "/")
	}
	isPrivate := func(path string) bool { return len(overlaps(privates, []string{path})) != 0 }
	ignored, kept := []string{}, []string{}
	for _, p := range []string{ordersDir, trail} {
		if git(root, "check-ignore", "-q", "--", p).code == 0 {
			ignored = append(ignored, p)
		} else if isPrivate(p) {
			kept = append(kept, p)
		}
	}
	if len(ignored) != 0 {
		integrationSay("records kept local: " + strings.Join(ignored, ", ") + " git-ignored")
	}
	if len(kept) != 0 {
		integrationSay("records kept local: " + strings.Join(kept, ", ") + " private in kitchen.config's [paths]")
	}
	local := append(ignored, kept...)
	status := git(root, "status", "--porcelain=v2", "-z", "--untracked-files=all", "--no-renames", "--", ordersDir, trail)
	records := []string{}
	for _, path := range statusPaths(status.stdout) {
		if !isPrivate(path) {
			records = append(records, path)
		}
	}
	if len(records) == 0 {
		return records, local
	}
	integrationSay("records " + strings.Join(records, ", "))
	r := git(root, append([]string{"add", "--"}, records...)...)
	if r.code == 0 {
		r = git(root, append([]string{"commit", "-q", "--only", "-m", "orders: " + slice + " landed, its records and trail row", "--"}, records...)...)
	}
	if r.code != 0 {
		args := strings.Join(records, " ")
		*issues = append(*issues, issue{Code: "records-not-committed", Message: strings.Join(records, ", ") + ": " + strings.TrimSpace(r.stderr), Fix: "git add -- " + args + ` && git commit -m "orders: ..." -- ` + args})
		return []string{}, local
	}
	return records, local
}

func integrationSteps(a integrationArgs, test, trail, rebuild string) []string {
	st := ".stations/" + a.slice
	check := "test    none: " + integrationNoTests + ", so it refuses"
	if test != "" {
		check = "check   independent review (plus screenshots for visible changes), then accepted card commands and " + test + " from a clean copy of the station's head"
	}
	push := "push    none without --push FILE: the landing stays local"
	if a.push != "" {
		push = "push    the chef's signed push in " + a.push + ", checked before anything lands: exactly its commit to its remote ref, and each submodule it names, nothing else"
	}
	// A records commit moves main past any commit the chef signed, so it is never pushed.
	publish := " locally, never pushed"
	build := "rebuild none: kitchen.config has no [display] rebuild"
	if a.noRebuild {
		build = "rebuild skipped (--no-rebuild)"
	} else if rebuild != "" {
		build = "rebuild if the landing changes " + integrationDisplay + "/: " + rebuild
	}
	close := "close   the cook's canvas window, if its cook has retired: by its recorded node, or the slice in its title; its area's frame too, in the same call, when it was the last window there"
	done := "done    jstack station done " + a.slice + ", if its cook has retired"
	if a.keepOpen {
		close, done = "close   skipped (--keep-open)", "done    skipped (--keep-open)"
	}
	tell := "tell    no one (--tell <agent> writes the note for other kitchens)"
	if a.tell != "" {
		if a.push == "" {
			tell = "tell    skipped (no --push): no published landing to send to " + a.tell
		} else {
			tell = "tell    " + a.tell + ": what landed in jstack and why (the landed commits' subjects), as the only standard output, and only once main is pushed"
		}
	}
	return []string{
		fmt.Sprintf("merge   main into slice/%s in %s, if main has moved: refused if %s has uncommitted changes, or if the merge conflicts (aborted, the files named)", a.slice, st, st),
		check,
		"land    only the tested commit. If main moved, merge it in and require fresh evidence unless it brought only work/, plans/, .plans/ and none of the slice's files; 3 tries, then refused",
		push, build, close, done,
		"trail   " + trail + ": the review result and the landing, with its commits and test result",
		"records commit the uncommitted files in " + ordersDir + "/ and " + trail + `, by path, as one "orders: ..." commit` + publish + "; any of those git ignores or kitchen.config's [paths] private names is kept local, never forced in",
		"tidy    jstack canvas tidy",
		"taste   the landing is recorded in " + landingsFile + ": line-check lists it until it has an accepted review or a taster's PASS",
		tell,
	}
}

func integrationPrint(a integrationArgs, data any) {
	var out io.Writer = os.Stdout
	if a.tell != "" {
		out = os.Stderr
	}
	if dry, ok := data.(integrationDryRun); ok {
		fmt.Fprintln(out, "dry run: nothing changed")
		for i, step := range dry.Steps {
			fmt.Fprintf(out, "%d. %s\n", i+1, step)
		}
		return
	}
	d, ok := data.(integrationDone)
	if !ok {
		return
	}
	land, tests := d.Land, d.Tests
	fmt.Fprintf(out, "%s: %d commit%s landed", a.slice, land.Commits, integrationPlural(land.Commits))
	if d.Merged {
		fmt.Fprint(out, " after merging main in")
	}
	if d.Tries > 1 {
		fmt.Fprintf(out, " on try %d, as main moved meanwhile", d.Tries)
	}
	fmt.Fprintf(out, "; main is now %s, was %s\n", integrationShort(land.To), integrationShort(land.From))
	passes := tests.Command + " passed"
	if tests.Passed != 0 {
		passes = fmt.Sprintf("%d suites PASS", tests.Passed)
	}
	fmt.Fprintf(out, "tests    %s at %s", passes, integrationShort(tests.At))
	if tests.At != land.To {
		fmt.Fprint(out, ", with only main's records merged in since")
	}
	push, tasted := "not pushed", "not yet: untasted until a taster's PASS names it"
	if d.Pushed {
		push = "main pushed to " + d.Remote
	}
	if d.Tasted {
		tasted = "yes: a taster's PASS names it"
	}
	rebuild, window, stationStatus, records := "not needed: the display's code did not change", "none closed", "kept", "none to commit"
	if d.Rebuilt != nil {
		rebuild = d.Rebuilt.Result + ": " + d.Rebuilt.Why
	}
	if a.keepOpen {
		window = "kept (--keep-open)"
	} else if len(d.Closed) != 0 {
		window = "closed " + strings.Join(d.Closed, ", ")
	}
	if d.Done {
		stationStatus = "removed"
	}
	if len(d.Records) != 0 {
		records = "committed " + strings.Join(d.Records, ", ")
	}
	fmt.Fprintf(out, "\npush     %s\ntasted   %s\nrebuild  %s\nwindow   %s\nstation  %s\ntrail    %s\nrecords  %s\n", push, tasted, rebuild, window, stationStatus, d.Trail, records)
	if a.tell != "" {
		if note, ok := d.Note.(string); ok {
			fmt.Fprintln(out, "tell     "+a.tell+": the note is on standard output")
			fmt.Fprintln(os.Stdout, note)
		} else {
			reason := "main was not pushed"
			if d.Pushed {
				reason = "nothing landed in jstack"
			}
			fmt.Fprintln(out, "tell     "+a.tell+": no note, as "+reason)
		}
	}
}

func integrationParse(args []string) (integrationArgs, bool) {
	var a integrationArgs
	positionals := []string{}
	bools := map[string]*bool{"--keep-open": &a.keepOpen, "--no-rebuild": &a.noRebuild, "--dry-run": &a.dryRun, "--json": &a.json, "--help": &a.help, "-h": &a.help}
	fail := func(why string) (integrationArgs, bool) {
		integrationSay(integrationUsage + "\njstack: error: " + why)
		return a, false
	}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			positionals = append(positionals, args[i+1:]...)
			break
		}
		key, value, inline := strings.Cut(arg, "=")
		if val, ok := bools[key]; ok {
			if inline {
				return fail("Option '" + key + "' does not take an argument")
			}
			*val = true
		} else if key == "--trail" || key == "--tell" || key == "--push" {
			if !inline {
				if i+1 >= len(args) {
					return fail("Option '" + key + " <value>' argument missing")
				}
				i++
				value = args[i]
				if strings.HasPrefix(value, "-") && value != "-" {
					return fail("Option '" + key + "' argument is ambiguous.\nDid you forget to specify the option argument for '" + key + "'?\nTo specify an option argument starting with a dash use '" + key + "=" + value + "'.")
				}
			}
			switch key {
			case "--trail":
				a.trail, a.trailSet = value, true
			case "--tell":
				a.tell, a.tellSet = value, true
			default:
				a.push = value
			}
		} else if strings.HasPrefix(arg, "-") && arg != "-" {
			return fail("Unknown option '" + key + "'")
		} else {
			positionals = append(positionals, arg)
		}
	}
	if a.help {
		fmt.Println(integrationUsage + `

land a finished plate: merge main in if it moved, test its head, station land (again if main moved meanwhile), push only what the chef signed, rebuild the chef's display, close the retired cook's window, station done, a trail row, commit the order's records, canvas tidy

  --keep-open          land what is committed and keep the cook's window and station: for a cook still working
  --no-rebuild         skip kitchen.config's [display] rebuild after a landing that changes the display
  --push               a push the chef signed with jstack sign push: checked before anything lands, then exactly its commit is pushed to its remote ref; without it nothing is pushed
  --trail              the order's trail (default: the newest .tsv in kitchen.config's trail folder)
  --tell               write a note for another kitchen's agent as the only standard output once main is pushed (no note without --push): run it as ` + "`> agent://AGENT`" + `
  --dry-run            print the steps and change nothing
  --json               print the envelope (CONTRACT.md)`)
		return a, true
	}
	if len(positionals) == 0 {
		return fail("the following arguments are required: SLICE")
	}
	if len(positionals) > 1 {
		return fail("unrecognized arguments: " + strings.Join(positionals[1:], " "))
	}
	a.slice = positionals[0]
	return a, true
}
