package main

import (
	"context"
	"fmt"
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
	"time"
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
	failed := false
	report := func(name string, code int, log string) {
		last := ""
		for line := range strings.SplitSeq(read(log), "\n") {
			if strings.TrimSpace(line) != "" {
				last = line
			}
		}
		if code == 0 {
			fmt.Printf("PASS %s: %s\n", name, last)
			must(os.Remove(log))
		} else {
			fmt.Printf("FAIL %s (exit %d): %s [log: %s]\n", name, code, last, log)
			failed = true
		}
	}
	for _, script := range mustGlob("jstack/hooks/test/*.test.sh") {
		if !exists(script) {
			continue
		}
		name := strings.TrimPrefix(script, "jstack/")
		log := filepath.Join(gateLogs, strings.ReplaceAll(name, "/", "_")+".log")
		report(name, runLogged(log, "bash", script), log)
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
		name := strings.TrimPrefix(dir, "jstack/")
		log := filepath.Join(gateLogs, strings.ReplaceAll(name, "/", "_")+".log")
		for i := range tests {
			tests[i] = "./" + tests[i]
		}
		code := runLogged(log, bunExecutable(), append([]string{"test", "--timeout", "0"}, tests...)...)
		counts := bunCounts.FindAllString(read(log), -1)
		line := ""
		if len(counts) != 0 {
			line = strings.Join(counts, " ") + " "
		}
		appendLog(log, line)
		report(name+"/*.test.ts", code, log)
	}

	if runtime.GOOS == "darwin" && runtime.GOARCH == "arm64" && exists("chipolata/native/Cargo.toml") {
		log := filepath.Join(gateLogs, "chipolata-native.log")
		report("Chipolata", runLogged(log, "cargo", "test", "--locked", "--manifest-path", "chipolata/native/Cargo.toml"), log)
	}
	files := gateFiles("jstack", ".ts", true)
	log := filepath.Join(gateLogs, "tsc.log")
	ts := run(root, bunExecutable(), "-e", "console.log(require.resolve(\"typescript/package.json\", { paths: [`${process.cwd()}/jstack/dashboard`] }))")
	code := 2
	if ts.code == 0 {
		bin := filepath.Join(filepath.Dir(strings.TrimRight(ts.stdout, "\n")), "bin/tsc")
		code = runLogged(log, bunExecutable(), append([]string{bin, "--noEmit", "--erasableSyntaxOnly", "--allowImportingTsExtensions", "--module", "nodenext", "--target", "esnext", "--types", "node"}, files...)...)
		if code == 0 {
			appendLog(log, fmt.Sprintf("%d TypeScript files checked", len(files)))
		}
	} else {
		must(os.WriteFile(log, []byte(ts.stderr+"no TypeScript for jstack/dashboard: run bun run install:frozen at the repo root\n"), 0644))
	}
	report("tsc --erasableSyntaxOnly", code, log)

	log = filepath.Join(gateLogs, "invariants-check.log")
	code = runLogged(log, invariants, "--root", root, "--check")
	if code == 0 {
		appendLog(log, "every requirement held, no source count over its baseline")
	}
	report("invariants --check", code, log)
	if failed {
		return 1
	}
	return 0
}

var bunCounts = regexp.MustCompile(`(?m)^[\t ]*[0-9]+ (pass|fail)$`)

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

func gateLock(lock string) func() {
	for {
		err := os.Mkdir(lock, 0755)
		if err == nil {
			must(os.WriteFile(filepath.Join(lock, "pid"), []byte(strconv.Itoa(os.Getpid())+"\n"), 0644))
			return func() { must(os.RemoveAll(lock)) }
		}
		if !os.IsExist(err) {
			must(err)
		}
		pid, err := strconv.Atoi(strings.TrimSpace(read(filepath.Join(lock, "pid"))))
		if err == nil && pid > 0 && syscall.Kill(pid, 0) == syscall.ESRCH {
			must(os.RemoveAll(lock))
			continue
		}
		time.Sleep(time.Second)
	}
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
