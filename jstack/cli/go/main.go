package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

type problem struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Fix     string `json:"fix"`
}

type source struct {
	Source string `json:"source"`
	ReadAt string `json:"readAt"`
}

type envelope struct {
	Verb    string    `json:"verb"`
	Exit    int       `json:"exit"`
	Ok      bool      `json:"ok"`
	Data    any       `json:"data"`
	Errors  []problem `json:"errors"`
	Sources []source  `json:"sources"`
}

func respond(verb string, code int, data any, errors []problem, sources []source) envelope {
	if errors == nil {
		errors = []problem{}
	}
	if sources == nil {
		sources = []source{}
	}
	return envelope{verb, code, code == 0, data, errors, sources}
}

func jsonBytes(v any, indent string) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", indent)
	err := enc.Encode(v)
	return buf.Bytes(), err
}

func writeJSON(v any, indent string) error {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", indent)
	return enc.Encode(v)
}

var shellSafe = regexp.MustCompile(`^[\w@%+=:,./-]+$`)

func shellQuote(s string) string {
	if shellSafe.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'"
}

func main() {
	os.Exit(dispatch(os.Args[1:]))
}

func runPlayPenCookCommand(args []string) int {
	stop := args[0] == "__play-pen-stop"
	if len(args) != 2 && !stop || len(args) != 3 && stop {
		fmt.Fprintln(os.Stderr, "usage: jstack __play-pen-menus ROOT or __play-pen-stop ROOT ALLOCATION")
		return 2
	}
	run := func() error {
		host, err := initInstalled()
		if err != nil {
			return err
		}
		code, err := initIdentity(args[1])
		if err != nil {
			return err
		}
		if code.Root != args[1] || code.Worktree != code.Root {
			return fmt.Errorf("not a kitchen's main checkout: %s", args[1])
		}
		if stop {
			return playPenStop(context.Background(), host, code, args[2])
		}
		menus, err := playPenMenus(context.Background(), host, code)
		if err != nil {
			return err
		}
		return writeJSON(menus, "")
	}
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 3
	}
	return 0
}

func dispatch(args []string) int {
	const usage = "usage: jstack {init,launch,sync,check,hooks,orders,trail,formal,results,mascot,integrate,card,station,canvas,commit,doc,line-check,rehearse,chiperus,plans,binding,approve,destinations,events,lookup,sign} ..."
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, usage)
		return 2
	}
	switch args[0] {
	case "--help", "-h":
		fmt.Println(usage)
		return 0
	case "init":
		return runInitCLI(args[1:])
	case "launch":
		return initLaunch(args[1:])
	case "__project-read":
		return runProjectRequest(args[1:], "read")
	case "__project-publish":
		return runProjectRequest(args[1:], "publish")
	case "__project-display":
		return runProjectDisplay(args[1:])
	case "__project-chef":
		return runProjectChef(args[1:])
	case "__launch-cook":
		host, err := initInstalled()
		if err != nil || len(args) != 3 {
			fmt.Fprintln(os.Stderr, "usage: jstack __launch-cook ROOT ALLOCATION, from the installed launcher:", err)
			return 2
		}
		return runLaunchCook(host, args[1], args[2])
	case "__play-pen-menus", "__play-pen-stop":
		return runPlayPenCookCommand(args)
	case "__main-check":
		host, err := initInstalled()
		if err != nil || len(args) != 6 {
			fmt.Fprintln(os.Stderr, "usage: jstack __main-check ROOT OPERATION LANDING COMMIT AUTHORITY, from a host call:", err)
			return 2
		}
		return runMainCheck(host, args[1], args[2], args[3], args[4], args[5])
	case "__project-destination":
		return runProjectDestination(args[1:])
	case "__legacy-landing-destination":
		return runLegacyLandingDestination(args[1:])
	case "sync", "check", "hooks":
		return runCopyCLI(args)
	case "orders":
		return runOrders(args[1:])
	case "trail":
		return runTrail(args[1:])
	case "formal":
		return runFormal(args[1:])
	case "results":
		return runResults(args[1:])
	case "mascot":
		return runMascot(args[1:])
	case "integrate":
		exe, _ := os.Executable()
		core := filepath.Join(filepath.Dir(exe), "go-core")
		if err := syscall.Exec(core, append([]string{core}, args...), os.Environ()); err != nil {
			fmt.Fprintf(os.Stderr, "%s: %v; from the source checkout run bash jstack/harness/go/install.sh [KITCHEN_ROOT] with Go 1.27.4\n", core, err)
			return 2
		}
		return 0
	case "lookup":
		return runChefLookupCLI(args[1:])
	case "actor":
		return runChefCLI(args)
	case "plans":
		return runPlansCLI(args[1:])
	case "binding", "approve", "destinations", "events", "kitchen", "admit":
		return runChefVerbCLI(args)
	case "sign":
		return runSignCLI(args[1:])
	case "station":
		if len(args) > 1 && (args[1] == "release" || args[1] == "keep") {
			return runChefVerbCLI(args)
		}
		return runBunCLI(args)
	case "card", "canvas", "commit", "doc", "line-check", "rehearse":
		return runBunCLI(args)
	default:
		fmt.Fprintf(os.Stderr, "%s\njstack: error: no verb %s\n", usage, args[0])
		return 2
	}
}

func runBunCLI(args []string) int {
	entry := frameworkPath("cli", "jstack.ts")
	bun, err := exec.LookPath("bun")
	if err == nil {
		err = syscall.Exec(bun, append([]string{bun, "--no-install", "--no-env-file", entry}, args...), os.Environ())
	}
	fmt.Fprintf(os.Stderr, "%s: %v; install Bun 1.4.5 on PATH\n", entry, err)
	return 2
}

func frameworkPath(parts ...string) string {
	root := os.Getenv("JSTACK_ROOT")
	if root == "" {
		exe, _ := os.Executable()
		root = filepath.Join(filepath.Dir(exe), "..", "..")
	}
	for _, dir := range []string{"jstack", "kitchen"} {
		file := filepath.Join(append([]string{root, dir}, parts...)...)
		if _, err := os.Stat(file); err == nil {
			return file
		}
	}
	return filepath.Join(append([]string{root, "jstack"}, parts...)...)
}
