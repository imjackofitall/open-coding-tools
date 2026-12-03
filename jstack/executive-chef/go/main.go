package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

const (
	orch         = ".scratch/orchestration"
	sentDir      = orch + "/sent"
	nodesDir     = orch + "/nodes"
	ordersDir    = "work/orders"
	lanesDir     = orch + "/lanes"
	landingsFile = orch + "/landings.jsonl"
)

func main() { os.Exit(dispatch(os.Args[1:])) }

func dispatch(args []string) (code int) {
	if len(args) == 1 && (args[0] == "--help" || args[0] == "-h") {
		fmt.Println("usage: go-core {integrate|test|verify-review} [arguments]")
		return 0
	}
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: go-core {integrate|test|verify-review} [arguments]")
		return 2
	}
	defer func() {
		if err := recover(); err != nil {
			failure, ok := err.(boundaryError)
			if !ok {
				panic(err)
			}
			fmt.Fprintf(os.Stderr, "%s: %s\n", args[0], failure)
			code = 1
		}
	}()
	switch args[0] {
	case "integrate":
		return integrate(args[1:])
	case "test":
		return testGate(args[1:])
	case "verify-review":
		return verifyReview(args[1:])
	default:
		fmt.Fprintf(os.Stderr, "go-core: unknown command %s\n", args[0])
		return 2
	}
}

type boundaryError string

type result struct {
	code           int
	stdout, stderr string
}

func (r result) output() string { return r.stdout + r.stderr }

func run(dir, name string, args ...string) result {
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	return runCommand(cmd)
}

func runCommand(cmd *exec.Cmd) result {
	var out, log bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &log
	code := exitCode(cmd.Run(), &log)
	return result{code, out.String(), log.String()}
}

func exitCode(err error, log io.Writer) int {
	if err == nil {
		return 0
	}
	if e, ok := err.(*exec.ExitError); ok && e.ExitCode() >= 0 {
		return e.ExitCode()
	}
	fmt.Fprintln(log, err)
	return 127
}

func git(dir string, args ...string) result {
	return run(dir, "git", args...)
}

func mainRoot(cwd string) (string, error) {
	r := git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if r.code != 0 {
		return "", fmt.Errorf("%s is not in a git checkout", cwd)
	}
	return filepath.EvalSymlinks(filepath.Dir(strings.TrimSpace(r.stdout)))
}

var unquoted = regexp.MustCompile(`^[\w@%+=:,./-]+$`)

func q(s string) string {
	if unquoted.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'"'"'`) + "'"
}

func exists(file string) bool {
	_, err := os.Stat(file)
	return !os.IsNotExist(err)
}

func read(file string) string {
	text, err := os.ReadFile(file)
	if err != nil && !os.IsNotExist(err) {
		panic(boundaryError(err.Error()))
	}
	return string(text)
}

func paths(raw string) []string {
	return strings.FieldsFunc(raw, func(r rune) bool { return r == 0 })
}

func overlaps(owned, changed []string) []string {
	var hit []string
	for _, p := range changed {
		for _, own := range owned {
			dir := strings.TrimRight(own, "/")
			if p == dir || strings.HasPrefix(p, dir+"/") {
				hit = append(hit, p)
				break
			}
		}
	}
	sort.Strings(hit)
	return hit
}

// The callers use --no-renames and porcelain v2. Record commits exclude conflicts.
func statusPaths(raw string, includeConflict ...bool) []string {
	var out []string
	for _, entry := range paths(raw) {
		switch {
		case strings.HasPrefix(entry, "? "):
			out = append(out, entry[2:])
		case strings.HasPrefix(entry, "1 "):
			out = append(out, strings.SplitN(entry, " ", 9)[8])
		case strings.HasPrefix(entry, "u ") && len(includeConflict) != 0 && includeConflict[0]:
			out = append(out, strings.SplitN(entry, " ", 11)[10])
		}
	}
	return out
}

type issue struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Fix     string `json:"fix"`
}

type envelope struct {
	Exit   int
	Errors []issue
	Data   json.RawMessage
}

type stationRequest struct{ Verb, Slice, ExpectedHead string }

type stationInfo struct {
	Slice, Path, Head, Branch, Card, Holder string
	History                                 []string
}

func decode(data json.RawMessage, to any) {
	if err := json.Unmarshal(data, to); err != nil {
		panic(boundaryError(err.Error()))
	}
}

func station(root string, args stationRequest) envelope {
	var e envelope
	bridge(root, "station", args, &e)
	return e
}

func stationList(root, slice string) []stationInfo {
	e := station(root, stationRequest{Verb: "list", Slice: slice})
	var data struct{ Stations []stationInfo }
	decode(e.Data, &data)
	return data.Stations
}

type kitchenConfig struct {
	trail, tests, rebuild string
	private               []string
}

func config(root string) kitchenConfig {
	var data struct {
		Paths struct {
			Shared  struct{ Trail string }
			Private []string
		}
		Tests   struct{ Command string }
		Display struct{ Rebuild string }
	}
	bridge(root, "config", nil, &data)
	return kitchenConfig{data.Paths.Shared.Trail, data.Tests.Command, data.Display.Rebuild, data.Paths.Private}
}

func bunExecutable() string {
	if bun := os.Getenv("JSTACK_BUN"); bun != "" {
		return bun
	}
	return "bun"
}

func bridge(root, verb string, request, response any) {
	cmd := exec.Command(bunExecutable(), "--no-install", "--no-env-file", frameworkFile(root, "bridge.ts"), verb)
	cmd.Dir = root
	data, err := json.Marshal(request)
	if err != nil {
		panic(boundaryError(err.Error()))
	}
	cmd.Stdin = bytes.NewReader(data)
	var log bytes.Buffer
	cmd.Stderr = &log
	out, err := cmd.Output()
	if err != nil {
		if msg := strings.TrimSpace(log.String()); msg != "" {
			panic(boundaryError(msg))
		}
		panic(boundaryError(err.Error()))
	}
	decode(out, response)
}

func frameworkFile(root, file string) string {
	if source := os.Getenv("JSTACK_ROOT"); source != "" {
		return filepath.Join(source, "jstack/executive-chef/go", file)
	}
	for _, start := range []string{root, nativeDir()} {
		for dir := start; ; dir = filepath.Dir(dir) {
			for _, area := range []string{"kitchen", "jstack"} {
				path := filepath.Join(dir, area, "executive-chef/go", file)
				if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
					return path
				}
			}
			if dir == filepath.Dir(dir) {
				break
			}
		}
	}
	panic(boundaryError("cannot find " + file + ": set JSTACK_ROOT to the source checkout"))
}
