package main

// Requirement: GATE-11 Nothing private is ever pushed
// A push MUST be refused when any commit it sends that the remote lacks adds or changes a path under one that
// kitchen.config's [paths] private lists (from the repo's root: `work/` is the folder, `kitchen.config` the file),
// naming each path and the commit that adds it. A commit that deletes such a path, and a kitchen whose
// kitchen.config lists none, push as before. The list is the main checkout's kitchen.config, so a push from a station
// or worktree whose own copy is older is checked the same. Private records that reach a public repo cannot be taken
// back (faults F36, F37).
// Scenario: WHEN a commit being pushed adds work/trail/o.tsv and [paths] private lists work/ THEN the push is refused, naming the path and the commit, and the remote is unchanged.
// Scenario: WHEN the commits being pushed only delete a private path, or touch none THEN the push goes through.
// Scenario: WHEN a worktree whose tracked kitchen.config lacks [paths] pushes a commit adding work/x.md, and the main checkout's lists work/ THEN the push is refused.
// Relied on: GATE-11 a push that adds a private path is refused, naming the path and the commit
// Relied on: GATE-11 a push that deletes a private path or touches none goes through
// Relied on: GATE-11 a push from a station or worktree is checked against the main checkout's kitchen.config
//
// Requirement: GATE-12 Only the kitchen's emails are ever pushed
// When kitchen.config's [git] emails lists any, a push MUST be refused when any commit it sends that the remote
// lacks has an author or committer email outside that list, naming each commit and email. A commit keeps its author
// when it is cherry-picked or rebased, so work written under an old email carries it into a public repo, where only
// a force push takes it out (fault F45). No [git] emails, and the push goes as before.
// Scenario: WHEN [git] emails lists test@example.com and a commit being pushed is authored by me@work.example THEN the push is refused, naming the commit and the email, and the remote is unchanged.
// Scenario: WHEN that commit is rewritten under test@example.com THEN the push goes through.
// Relied on: GATE-12 a push holding a commit by an email [git] emails doesn't list is refused, naming the commit and email
//
// Requirement: GATE-8 A card change is committed only with its proof
// A commit that changes `.plans/<area>/cards/` MUST be refused unless each changed card carries a Card-Write proof
// (core/cards/proof.ts) for exactly that change, which only `jstack card` and the display make. A change only a human
// makes (a new card other than an agent's proposed idea, a move to ready or done, a verdict, the words, the priority)
// MUST also carry the owner key's signature, or, for anything but a verdict, the executive chef's proof (CARD-5).
// An agent's proposal is a new card in idea, with its agent set, no priority and no acceptance items.
// A card is never deleted, and nothing but cards lives in a cards/ folder.
// Scenario: WHEN an agent edits a card file by hand and commits it THEN the commit is refused.
// Scenario: WHEN an agent signs a move to ready with the card key alone THEN the commit is refused.
// Scenario: WHEN the human moves a card through the display THEN the commit goes through.
// Scenario: WHEN an agent proposes an idea through jstack card THEN the commit goes through, and the same card in
// ready or with a priority is refused.
// Relied on: GATE-8 a card edited by hand is refused at commit
// Relied on: GATE-8 a move to ready without the owner key is refused
// Relied on: GATE-8 the human's move with the owner key goes through
// Relied on: GATE-8 an agent's take through jstack card goes through
// Relied on: GATE-8 an agent's proposed idea goes through, and the same card as ready or with a priority does not
//
// Requirement: GATE-9 A commit is judged on what it commits
// The pre-commit checks MUST judge the commit's index (GIT_INDEX_FILE in a hook), never the working tree: one cook's
// untracked or unstaged work MUST NOT refuse another's commit, and a broken requirement that is staged MUST.
// Scenario: WHEN an untracked file holds a broken requirement and a clean file is staged THEN the commit goes through.
// Scenario: WHEN that broken requirement is staged THEN the commit is refused.
// Relied on: GATE-9 only what is staged decides the invariants check
//
// Requirement: GATE-10 The gate's copy is never indexed
// The pre-commit copy of the index MUST be made inside a folder whose name ends `.noindex`, which macOS Spotlight
// never indexes: a whole tree copied per commit, by every cook at once, would keep Spotlight busy with files gone
// seconds later.
// Scenario: WHEN a commit runs the pre-commit checks THEN its copy is made under <tmpdir>/jstack-gate.noindex/ and removed after.
// Relied on: GATE-10 the gate copies the commit into a folder Spotlight never indexes
//
// Requirement: STATION-GATE-1 Cooks commit only their station's owned paths
// A cook MUST commit in .stations/<slice> on slice/<slice>, and every staged path MUST fall under the sent brief's Owns.
// Relied on: STATION-GATE-1 a cook cannot commit on main
// Relied on: STATION-GATE-1 a station cannot commit an undeclared path
//
// Requirement: STATION-GATE-2 Unstaged work does not decide station ownership
// The gate MUST only check paths in the commit's index, including deletions.
// Relied on: STATION-GATE-2 a cook may commit its staged paths while unrelated edits remain unstaged
//
// Requirement: STATION-GATE-3 Only integration pushes fast-forward updates
// Cooks MUST NOT push. A push MUST NOT delete or replace an existing ref unless it fast-forwards a branch.
// Relied on: STATION-GATE-3 a cook cannot push its station commit
// Relied on: STATION-GATE-3 integration may fast-forward the remote but cannot rewind it
//
// Requirement: STATION-GATE-4 Runtime and dependency exceptions are declared
// Changed Python and Java sources or entry points and, in station commits, added or changed npm dependencies
// MUST be refused unless the kitchen declares their paths or names in [git] runtime_exceptions or dependency_exceptions.
// Relied on: STATION-GATE-4 forbidden runtime files require a declared path exception
// Relied on: STATION-GATE-4 new and changed dependencies require declared name exceptions
// Relied on: a kitchen can commit dependencies and imported prose outside a station
//
// Requirement: STATION-GATE-5 A touched prose file follows the kitchen's writing rules
// Every prose file a station commit touches MUST use Australian spellings and front matter, without em dashes, in
// every line, including wording that was already there: touching a file means leaving it clean (the scout rule).
// Literal commands and quotations are left alone.
// Relied on: STATION-GATE-5 a touched prose file is checked whole, except quotes and commands
// Relied on: a kitchen can commit dependencies and imported prose outside a station
import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
)

type result struct {
	stdout, stderr string
	err            error
}

func run(dir, name string, args ...string) result {
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	return capture(cmd)
}

func capture(cmd *exec.Cmd) result {
	var out, err bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &err
	runErr := cmd.Run()
	return result{out.String(), err.String(), runErr}
}

func git(args ...string) result { return run("", "git", args...) }

const jsSpaceRunes = `\t\n\v\f\r \x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`
const jsSpace = `[` + jsSpaceRunes + `]`

func jsWhitespace(r rune) bool { return r == '\ufeff' || r != '\u0085' && unicode.IsSpace(r) }
func trim(s string) string     { return strings.TrimFunc(s, jsWhitespace) }

func exists(file string) bool {
	_, err := os.Stat(file)
	return err == nil
}

var zero = regexp.MustCompile(`^0+$`)

type row struct{ old, next, mode, status, rel string }

type gate struct{ root, top, core, main, bin string }

func (g gate) native(name string, args ...string) result {
	file := filepath.Join(g.bin, name)
	cmd := exec.Command(file, args...)
	cmd.Dir = g.root
	cmd.Env = append(os.Environ(), "JSTACK_ROOT="+filepath.Dir(g.top))
	r := capture(cmd)
	if os.IsNotExist(r.err) {
		r.stderr = fmt.Sprintf("%s is missing. From the source checkout run: bash jstack/harness/go/install.sh [KITCHEN_ROOT]", file)
	}
	return r
}

func (g gate) staged() ([]row, error) {
	base := "HEAD"
	if git("rev-parse", "--verify", "-q", base).err != nil {
		base = trim(git("hash-object", "-t", "tree", "/dev/null").stdout)
	}
	r := git("diff-index", "--cached", "-z", "--no-renames", base)
	if r.err != nil {
		return nil, fmt.Errorf("git diff-index could not list what this commit stages: %s", trim(r.stderr))
	}
	parts := strings.Split(r.stdout, "\x00")
	rows := make([]row, 0, len(parts)/2)
	for i := 0; i+1 < len(parts); i += 2 {
		f := strings.Split(parts[i], " ")
		if len(f) != 5 || parts[i+1] == "" {
			return nil, fmt.Errorf("git diff-index returned an invalid staged path")
		}
		rows = append(rows, row{f[2], f[3], f[1], f[4], parts[i+1]})
	}
	return rows, nil
}

func (g gate) preCommit(rows []row) ([]string, error) {
	if len(rows) == 0 {
		return nil, nil
	}
	dir := filepath.Join(os.TempDir(), "jstack-gate.noindex")
	if err := os.MkdirAll(dir, 0777); err != nil {
		return nil, err
	}
	copy, err := os.MkdirTemp(dir, "copy-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(copy)
	r := git("checkout-index", "-a", "--prefix="+copy+"/")
	if r.err != nil {
		return []string{"git checkout-index could not copy what this commit stages, so it cannot be checked:\n" + trim(r.stderr)}, nil
	}
	// The previous formal run leaves its results outside the index.
	const results = ".scratch/formal/results.json"
	if src := filepath.Join(g.root, results); exists(src) {
		if err := copyResults(src, filepath.Join(copy, results)); err != nil {
			return nil, err
		}
	}
	var inv, orders bool
	for _, row := range rows {
		if strings.HasPrefix(row.rel, ".plans/") {
			orders = true
		} else {
			inv = true
		}
	}
	var out []string
	check := func(what string, r result) {
		if r.err != nil {
			text := trim(r.stdout + r.stderr)
			if text == "" {
				text = r.err.Error()
			}
			out = append(out, "The "+what+" fails on what this commit stages, so it waits until it passes:\n"+text)
		}
	}
	if inv {
		check("invariants check", g.native("invariants", "--check", "--root", copy))
	}
	if orders {
		check("orders check", g.native("jstack", "orders", "check", "--kitchen", copy))
	}
	return out, nil
}

func copyResults(src, dest string) error {
	if err := os.MkdirAll(filepath.Dir(dest), 0777); err != nil {
		return err
	}
	if link, err := os.Readlink(src); err == nil {
		if !filepath.IsAbs(link) {
			link = filepath.Join(filepath.Dir(src), link)
		}
		if err := os.Remove(dest); err != nil && !os.IsNotExist(err) {
			return err
		}
		return os.Symlink(link, dest)
	}
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if err := os.Remove(dest); err != nil && !os.IsNotExist(err) {
		return err
	}
	return os.WriteFile(dest, data, 0666)
}

var fixSubject = regexp.MustCompile(`^fix(\([^)]*\))?!?:`)
var namedRequirement = regexp.MustCompile(`(?:^|[^A-Za-z0-9])([A-Z][A-Z0-9]*-[0-9]+)`)
var addedRequirement = regexp.MustCompile(`Requirement:` + jsSpace + `+[A-Z][A-Z0-9]*-[0-9]+`)

func (g gate) fixRule(message string) []string {
	for line := range strings.SplitSeq(message, "\n") {
		if trim(line) == "" {
			continue
		}
		if !fixSubject.MatchString(line) {
			return nil
		}
		break
	}
	if trim(message) == "" {
		return nil
	}
	inv := filepath.Join(g.top, "invariants/invariants")
	var data struct {
		Data struct{ Requirements []struct{ ID string } }
	}
	// A failed check can still report known requirement IDs.
	r := g.native("invariants", "--json", "--root", filepath.Dir(g.top))
	if json.Unmarshal([]byte(r.stdout), &data) != nil || data.Data.Requirements == nil {
		why := r.stderr
		if why == "" {
			why = fmt.Sprintf("%q --json gave no requirement list. Run it to see why.", inv)
		}
		return []string{"This fix commit cannot be checked: " + why}
	}
	for _, match := range namedRequirement.FindAllStringSubmatch(message, -1) {
		for _, req := range data.Data.Requirements {
			if req.ID == match[1] {
				return nil
			}
		}
	}
	diff := git("diff", "--cached", "-U0")
	for line := range strings.SplitSeq(diff.stdout, "\n") {
		if strings.HasPrefix(line, "+") && !strings.HasPrefix(line, "+++") && addedRequirement.MatchString(line[1:]) {
			return nil
		}
	}
	return []string{fmt.Sprintf(`A fix names the requirement it restores (invariants, not bandaids). This message names no requirement ID the kitchen knows, and the commit adds no Requirement block.
Put the ID in the message, e.g. "fix(cli): restores SYNC-1, an edited copy is never overwritten", or add the missing %s block and its test to this commit. %q lists the IDs.`, "`Requirement: <ID> <Name>`", inv)}
}

func main() {
	if len(os.Args) == 4 && os.Args[1] == "__destination" {
		os.Exit(printDestination(os.Args[2], os.Args[3]))
	}
	os.Exit(gateMain(os.Args[1:], destinationClassifier(installedDestinationHook)))
}

func gateMain(args []string, classify func(string) (destinationState, error)) int {
	if !(len(args) == 1 && args[0] == "pre-commit" ||
		len(args) == 2 && args[1] != "" && (args[0] == "commit-msg" || args[0] == "pre-push")) {
		fmt.Fprintln(os.Stderr, "usage: git-gate pre-commit | commit-msg <message file> | pre-push <remote>  (git's ref lines on stdin)")
		return 2
	}
	verb := args[0]
	kind := "Commit"
	if verb == "pre-push" {
		kind = "Push"
	}
	refuse := func(problems ...string) int {
		fmt.Fprintf(os.Stderr, "%s refused by jstack's %s gate:\n\n%s\n", kind, verb, strings.Join(problems, "\n\n"))
		return 1
	}
	root := git("rev-parse", "--show-toplevel")
	if root.err != nil {
		return refuse("git could not find the checkout: " + trim(root.stderr))
	}
	if verb == "pre-commit" {
		if err := refuseManagedPlans(trim(root.stdout), classify); err != nil {
			return refuse(err.Error())
		}
	}
	exe, err := os.Executable()
	if err != nil {
		return refuse(err.Error())
	}
	g := gate{root: trim(root.stdout), bin: filepath.Dir(exe), top: os.Getenv("JSTACK_GATE_DIR")}
	if g.top == "" {
		g.top = filepath.Join(g.root, "kitchen")
		if !exists(filepath.Join(g.top, "git-hooks/pre-commit")) {
			g.top = filepath.Join(g.root, "jstack")
		}
	}
	if verb != "commit-msg" {
		common := git("rev-parse", "--path-format=absolute", "--git-common-dir")
		if common.err != nil {
			return refuse("git could not find the main checkout: " + trim(common.stderr))
		}
		g.main = filepath.Dir(trim(common.stdout))
	}
	for _, dir := range []string{filepath.Join(g.top, "dashboard/core"), filepath.Join(g.top, "../dashboard/core")} {
		if exists(filepath.Join(dir, "cards/proof.ts")) {
			g.core = dir
			break
		}
	}
	var problems []string
	switch verb {
	case "pre-push":
		input, err := io.ReadAll(os.Stdin)
		if err != nil {
			return refuse("git's ref lines could not be read: " + err.Error())
		}
		problems = g.prePush(args[1], string(input))
	case "pre-commit", "commit-msg":
		rows, err := g.staged()
		if err != nil {
			return refuse("Cannot check the staged commit: " + err.Error())
		}
		if verb == "pre-commit" {
			problems, err = g.commitProblems(rows)
		} else {
			var data []byte
			data, err = os.ReadFile(args[1])
			if err == nil {
				lines := strings.Split(string(data), "\n")
				message := lines[:0]
				for _, line := range lines {
					if !strings.HasPrefix(line, "#") {
						message = append(message, line)
					}
				}
				msg := strings.Join(message, "\n")
				problems = append(g.fixRule(msg), g.cards(msg, rows)...)
			}
		}
		if err != nil {
			return refuse("Cannot check the staged commit: " + err.Error())
		}
	}
	if len(problems) != 0 {
		return refuse(problems...)
	}
	return 0
}
