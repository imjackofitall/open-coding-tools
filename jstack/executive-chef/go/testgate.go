package main

import (
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"syscall"
)

const gateLogs = ".scratch/test/jstack"
const gateWork = ".scratch/at.noindex"

func must(err error) {
	if err != nil {
		panic(boundaryError(err.Error()))
	}
}

func testGate(args []string) int {
	root, err := os.Getwd()
	must(err)
	switch {
	case len(args) == 0:
	case len(args) == 1 && (args[0] == "--help" || args[0] == "-h"):
		fmt.Println("usage: jstack/test.sh [--at <ref>]")
		return 0
	case len(args) == 2 && args[0] == "--at" && args[1] != "":
		return gateAt(root, args[1])
	default:
		fmt.Fprintln(os.Stderr, "usage: jstack/test.sh [--at <ref>]")
		return 2
	}
	// JSTACK_INVARIANTS remains an explicit override for historical replays.
	invariants := os.Getenv("JSTACK_INVARIANTS")
	if invariants == "" {
		invariants = filepath.Join(nativeDir(), "invariants")
		if st, err := os.Stat(invariants); err != nil || !st.Mode().IsRegular() || st.Mode()&0111 == 0 {
			fmt.Fprintf(os.Stderr, "Missing executable %s; run bash jstack/harness/go/install.sh [KITCHEN_ROOT] from the source checkout with pinned GO.\n", invariants)
			return 127
		}
	}
	must(os.MkdirAll(gateLogs, 0755))
	defer gateLock(gateLogs + ".lock")()
	// The slots live in the account's own temporary folder, which no run's private TMPDIR moves, so every gate this
	// account starts, in any checkout or run folder, shares the core count with this one.
	if runSuites(gateSuites(root, invariants), runtime.NumCPU(), filepath.Join(accountTemp(), "jstack-gate-slots"), os.Stdout) {
		return 1
	}
	return 0
}

// accountTemp is the account's temporary folder, fixed for the account whatever TMPDIR says: confstr's
// DARWIN_USER_TEMP_DIR on macOS, else a folder named for the user under /tmp.
func accountTemp() string {
	if runtime.GOOS != "darwin" {
		return filepath.Join("/tmp", "jstack-"+strconv.Itoa(os.Getuid()))
	}
	out, err := exec.Command("/usr/bin/getconf", "DARWIN_USER_TEMP_DIR").Output()
	must(err)
	dir, err := filepath.EvalSymlinks(strings.TrimSpace(string(out)))
	must(err)
	return dir
}

// A gate suite runs as one or more parts. The suite's log is its parts' logs joined in order, then its summary, if it
// has one; the log's last line sums it up.
type gateSuite struct {
	name, log string
	parts     []gatePart
	summary   func(log string)
}

// A gate part writes all its output to its own log and returns its exit code. A named part's output follows its name
// in the suite's log, as one Bun run names each test file.
type gatePart struct {
	name string
	run  func(log string) int
}

func (s gateSuite) partLog(i int) string {
	if len(s.parts) == 1 {
		return s.log
	}
	return fmt.Sprintf("%s.%d", s.log, i)
}

// gateSuites lists the suites in report order. No suite or part shares state with another, so any may run at once.
func gateSuites(root, invariants string) []gateSuite {
	var suites []gateSuite
	add := func(name, file string, summary func(string), parts ...gatePart) {
		suites = append(suites, gateSuite{name, filepath.Join(gateLogs, file+".log"), parts, summary})
	}
	for _, script := range mustGlob("jstack/hooks/test/*.test.sh") {
		if !exists(script) {
			continue
		}
		name := strings.TrimPrefix(script, "jstack/")
		add(name, strings.ReplaceAll(name, "/", "_"), nil, gatePart{run: func(log string) int { return runLogged(log, "bash", script) }})
	}
	for _, dir := range append(mustGlob("jstack/*"), ".omp/tests") {
		st, err := os.Stat(dir)
		if os.IsNotExist(err) {
			continue
		}
		must(err)
		if dir == "jstack/dashboard" || !st.IsDir() {
			continue
		}
		tests := gateFiles(dir, ".test.ts", false)
		if len(tests) == 0 {
			continue
		}
		// One Bun per test file, so a folder's files run at once and the longest file, not the folder, sets the time.
		// The largest timer, not 0, means no per-test limit: with --timeout 0, Bun 1.4.5 arms its 5 s default once a
		// node:test test sets its own timeout, then SIGTERMs a later test's children (chef.test.ts R-JSTK-45 under load).
		parts := make([]gatePart, len(tests))
		for i, test := range tests {
			parts[i] = gatePart{test, func(log string) int {
				return runLogged(log, bunExecutable(), "test", "--timeout", "2147483647", "./"+test)
			}}
		}
		name := strings.TrimPrefix(dir, "jstack/")
		add(name+"/*.test.ts", strings.ReplaceAll(name, "/", "_"), bunSummary, parts...)
	}
	if runtime.GOOS == "darwin" && runtime.GOARCH == "arm64" && exists("chipolata/native/Cargo.toml") {
		add("Chipolata", "chipolata-native", nil, gatePart{run: func(log string) int {
			return runLogged(log, "cargo", "test", "--locked", "--manifest-path", "chipolata/native/Cargo.toml")
		}})
	}
	add("tsc --erasableSyntaxOnly", "tsc", nil, gatePart{run: func(log string) int {
		files := gateFiles("jstack", ".ts", true)
		ts := run(root, bunExecutable(), "-e", "console.log(require.resolve(\"typescript/package.json\", { paths: [`${process.cwd()}/jstack/dashboard`] }))")
		if ts.code != 0 {
			must(os.WriteFile(log, []byte(ts.stderr+"no TypeScript for jstack/dashboard: run bun run install:frozen at the repo root\n"), 0644))
			return 2
		}
		bin := filepath.Join(filepath.Dir(strings.TrimRight(ts.stdout, "\n")), "bin/tsc")
		code := runLogged(log, bunExecutable(), append([]string{bin, "--noEmit", "--erasableSyntaxOnly", "--allowImportingTsExtensions", "--module", "nodenext", "--target", "esnext", "--types", "node"}, files...)...)
		if code == 0 {
			appendLog(log, fmt.Sprintf("%d TypeScript files checked", len(files)))
		}
		return code
	}})
	add("invariants --check", "invariants-check", nil, gatePart{run: func(log string) int {
		code := runLogged(log, invariants, "--root", root, "--check")
		if code == 0 {
			appendLog(log, "every requirement held, no source count over its baseline")
		}
		return code
	}})
	return suites
}

// bunSummary ends a folder's log with its pass and fail counts summed over its files, as one Bun run prints them.
func bunSummary(log string) {
	pass, fail, found := 0, 0, false
	for _, m := range bunCounts.FindAllStringSubmatch(read(log), -1) {
		n, err := strconv.Atoi(m[1])
		must(err)
		if m[2] == "pass" {
			pass += n
		} else {
			fail += n
		}
		found = true
	}
	line := ""
	if found {
		line = fmt.Sprintf(" %d pass  %d fail ", pass, fail)
	}
	appendLog(log, line)
}

type partResult struct {
	code  int
	fault any
}

// runSuites starts the suites' parts in list order, at most jobs at once, and reports each suite in list order as
// soon as it and every suite before it have finished, so the report reads the same however the parts interleave. A
// suite's exit code is its first failing part's. It returns whether any suite failed. A part's panic is raised again
// here, on the caller's goroutine, where dispatch reports it.
//
// Each of the jobs workers also holds an flock on its own file in slotDir while its part runs. Every gate sharing
// slotDir takes the same files, so all of them together run at most jobs parts, and a killed gate's locks go with it.
func runSuites(suites []gateSuite, jobs int, slotDir string, out io.Writer) (failed bool) {
	must(os.MkdirAll(slotDir, 0700))
	done := make([][]chan partResult, len(suites))
	for i, s := range suites {
		done[i] = make([]chan partResult, len(s.parts))
		for j := range done[i] {
			done[i][j] = make(chan partResult, 1)
		}
	}
	slots := make(chan int, jobs)
	for w := range jobs {
		slots <- w
	}
	go func() {
		for i, s := range suites {
			for j, part := range s.parts {
				w := <-slots
				go func() {
					defer func() { slots <- w }()
					done[i][j] <- runPart(func(log string) int {
						slot, err := os.OpenFile(filepath.Join(slotDir, strconv.Itoa(w)), os.O_CREATE|os.O_RDWR, 0600)
						must(err)
						defer slot.Close()
						must(syscall.Flock(int(slot.Fd()), syscall.LOCK_EX))
						return part.run(log)
					}, s.partLog(j))
				}()
			}
		}
	}()
	for i, s := range suites {
		code := 0
		for j := range s.parts {
			r := <-done[i][j]
			if r.fault != nil {
				panic(r.fault)
			}
			if code == 0 {
				code = r.code
			}
		}
		if len(s.parts) > 1 {
			joinLogs(s)
		}
		if s.summary != nil {
			s.summary(s.log)
		}
		last := ""
		for line := range strings.SplitSeq(read(s.log), "\n") {
			if strings.TrimSpace(line) != "" {
				last = line
			}
		}
		if code == 0 {
			fmt.Fprintf(out, "PASS %s: %s\n", s.name, last)
			must(os.Remove(s.log))
		} else {
			fmt.Fprintf(out, "FAIL %s (exit %d): %s [log: %s]\n", s.name, code, last, s.log)
			failed = true
		}
	}
	return failed
}

func runPart(part func(string) int, log string) (r partResult) {
	defer func() { r.fault = recover() }()
	return partResult{code: part(log)}
}

func joinLogs(s gateSuite) {
	file, err := os.Create(s.log)
	must(err)
	defer func() { must(file.Close()) }()
	for i, p := range s.parts {
		if p.name != "" {
			_, err = fmt.Fprintf(file, "%s:\n", p.name)
			must(err)
		}
		part, err := os.Open(s.partLog(i))
		must(err)
		_, err = io.Copy(file, part)
		must(err)
		must(part.Close())
		must(os.Remove(s.partLog(i)))
	}
}

var bunCounts = regexp.MustCompile(`(?m)^[\t ]*([0-9]+) (pass|fail)$`)

func runLogged(log, program string, args ...string) int {
	file, err := os.Create(log)
	must(err)
	defer func() { must(file.Close()) }()
	cmd := exec.Command(program, args...)
	cmd.Stdout, cmd.Stderr = file, file
	return exitCode(cmd.Run(), file)
}

func appendLog(log, line string) {
	file, err := os.OpenFile(log, os.O_WRONLY|os.O_APPEND, 0)
	must(err)
	_, err = fmt.Fprintln(file, line)
	must(err)
	must(file.Close())
}

func mustGlob(pattern string) []string {
	matches, err := filepath.Glob(pattern)
	must(err)
	return matches
}

func gateFiles(dir, suffix string, pruneDashboard bool) []string {
	var out []string
	must(filepath.WalkDir(dir, func(file string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Name() == "node_modules" || (pruneDashboard && file == "jstack/dashboard") {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.HasSuffix(file, suffix) {
			out = append(out, file)
		}
		return nil
	}))
	sort.Strings(out)
	return out
}

// gateLock holds an flock on the folder lock until the returned release runs. The kernel drops it however the gate
// ends, so no process ID is trusted and no gate waits on one that has gone. The folder stays, because a gate that
// removed it could let the next gate lock a new folder while a third still waits on the old one.
func gateLock(lock string) func() {
	must(os.MkdirAll(lock, 0755))
	held, err := os.Open(lock)
	must(err)
	must(syscall.Flock(int(held.Fd()), syscall.LOCK_EX))
	return func() { must(held.Close()) }
}

func nativeDir() string {
	exe, err := os.Executable()
	must(err)
	exe, err = filepath.EvalSymlinks(exe)
	must(err)
	return filepath.Dir(exe)
}

func gateAt(root, ref string) int {
	commit := git(root, "rev-parse", "--verify", "--quiet", "--end-of-options", ref+"^{commit}")
	if commit.code != 0 {
		fmt.Fprintf(os.Stderr, "--at: %s is not a commit here\n", ref)
		return 2
	}
	sha := strings.TrimSpace(commit.stdout)
	wt := filepath.Join(root, gateWork, fmt.Sprintf("%s-%d", sha, os.Getpid()))
	must(os.MkdirAll(gateWork, 0755))
	made := git(root, "worktree", "add", "--quiet", "--detach", wt, sha)
	if made.code != 0 {
		fmt.Fprint(os.Stderr, made.stderr)
		return 2
	}
	defer git(root, "worktree", "remove", "--force", wt)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()
	linkDependencies(root, wt, []string{"node_modules", "jstack/dashboard/node_modules"})
	cmd := exec.CommandContext(ctx, "bash", "jstack/test.sh")
	cmd.Dir = wt
	cmd.Env = append(os.Environ(), "JSTACK_NATIVE_DIR="+nativeDir())
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	code := exitCode(cmd.Run(), os.Stderr)
	if ctx.Err() != nil {
		return 130
	}
	if code != 0 && exists(filepath.Join(wt, gateLogs)) {
		out := filepath.Join(".scratch/test/at", sha)
		must(os.RemoveAll(out))
		must(os.MkdirAll(filepath.Dir(out), 0755))
		copied := run(root, "cp", "-R", filepath.Join(wt, gateLogs), out)
		if copied.code != 0 {
			fmt.Fprint(os.Stderr, copied.stderr)
		}
		fmt.Println("failing logs kept in " + out)
	}
	return code
}

func linkDependencies(root, wt string, modules []string) {
	for _, dir := range modules {
		from, to := filepath.Join(root, dir), filepath.Join(wt, dir)
		if exists(from) && exists(filepath.Dir(to)) && !exists(to) {
			must(os.Symlink(from, to))
		}
	}
}

func testAt(root, command, head string) result {
	parent := filepath.Join(root, gateWork)
	must(os.MkdirAll(parent, 0755))
	wt, err := os.MkdirTemp(parent, head[:12]+"-")
	must(err)
	made := git(root, "worktree", "add", "--quiet", "--detach", wt, head)
	if made.code != 0 {
		must(os.RemoveAll(wt))
		return result{code: made.code, stdout: fmt.Sprintf("git worktree add %s %s: %s", wt, head, strings.TrimSpace(made.stderr))}
	}
	defer git(root, "worktree", "remove", "--force", wt)
	linkDependencies(root, wt, []string{"node_modules", "jstack/dashboard/node_modules", "dashboard/node_modules"})
	cmd := exec.Command("bash", "-c", command)
	cmd.Dir = wt
	cmd.Env = append(os.Environ(), "JSTACK_NATIVE_DIR="+nativeDir())
	return runCommand(cmd)
}
