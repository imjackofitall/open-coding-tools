package main

// jstack plans where: one rule for where every plans path lands (specifications/jstack/plans.md, "Where paths
// resolve"). A plans path is written `.plans/P` in both layouts; jstack resolves it under the kitchen's plans folder.

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const (
	plansInRepo      = "in-repo"
	plansStandalone  = "standalone"
	plansConfigFile  = "kitchen.config"
	plansSharedTable = "paths.shared"
)

// The keys whose values are plans records, and the names a plans path may not start with, from plans.md's tables.
var (
	plansKeys     = []string{"trail", "faults"}
	plansReserved = []string{"menus", "approvals", "proposals", "reports", "cutover.json"}
)

type plansWhereReport struct {
	Layout       string            `json:"layout"`
	PlansFolder  string            `json:"plans_folder"`
	PlansGitRoot string            `json:"plans_git_root"`
	Namespace    string            `json:"namespace"`
	Shared       map[string]string `json:"shared"`
}

// Works out the layout of code's kitchen and resolves every [paths.shared] key. It reads only.
func plansWhere(ctx context.Context, code initCheckout, account string) (plansWhereReport, error) {
	b, err := bindingRead(code)
	if err != nil {
		return plansWhereReport{}, refuse("bad-binding", err.Error(), "Sign the binding again with jstack binding sign.")
	}
	// plans.md: "Only a live binding makes the kitchen bound." A pending or switching binding leaves the old in-repo
	// source the board everyone reads until the cutover makes it live, and a revoked binding no longer binds, so
	// every state but live keeps the in-repo layout.
	r := plansWhereReport{Layout: plansInRepo, PlansFolder: filepath.Join(code.Root, ".plans"), PlansGitRoot: code.Root, Shared: map[string]string{}}
	base := code.Root
	if b != nil && b.State == bindingLive {
		// A live kitchen is checked whole, as every route checks it, before its plans checkout is trusted.
		if b, err = kitchenResolve(ctx, code, account); err != nil {
			return plansWhereReport{}, err
		}
		base = b.Binding.PlansRoot
		r.Layout, r.Namespace, r.PlansGitRoot = plansStandalone, b.Binding.Namespace, base
		r.PlansFolder = filepath.Join(base, ".plans", b.Binding.Namespace)
	} else if info, err := os.Lstat(filepath.Join(r.PlansFolder, ".git")); err == nil && info.IsDir() {
		// A nested repository the code repository ignores is its own Git root; otherwise the code repo tracks it.
		r.PlansGitRoot = r.PlansFolder
	}
	shared, err := plansSharedRead(filepath.Join(code.Root, plansConfigFile))
	if err != nil {
		return plansWhereReport{}, err
	}
	for _, kv := range shared {
		key, value := kv[0], kv[1]
		bad := func(why, fix string) error {
			return refuse("bad-plans-path", fmt.Sprintf("%s [paths.shared] %s = %q %s", plansConfigFile, key, value, why), fix)
		}
		if !slices.Contains(plansKeys, key) {
			if r.Layout == plansStandalone && key == "todos" && (value == ".plans" || strings.HasPrefix(value, ".plans/")) {
				return plansWhereReport{}, bad("is under .plans/, which cooks never reach in a bound kitchen",
					"Set todos to a path in the code checkout outside .plans/, such as \"todos.md\".")
			}
			r.Shared[key] = filepath.Join(code.Root, value)
			continue
		}
		resolved, err := plansResolve(r, base, value, bad)
		if err != nil {
			return plansWhereReport{}, err
		}
		r.Shared[key] = resolved
	}
	return r, nil
}

// Resolves a plans key's `.plans/P` to P in the plans folder, refusing every form plans.md forbids. The folder that
// holds `.plans` is base; each part from `.plans` down that exists must be a real file or folder, not a link.
func plansResolve(r plansWhereReport, base, value string, bad func(why, fix string) error) (string, error) {
	const fix = "Write it as .plans/<path> inside the plans, such as \".plans/trail\"."
	if filepath.IsAbs(value) {
		return "", bad("is absolute", fix)
	}
	rest, ok := strings.CutPrefix(value, ".plans/")
	parts := strings.Split(strings.TrimSuffix(rest, "/"), "/")
	if slices.Contains(strings.Split(value, "/"), "..") {
		return "", bad("holds ..", fix)
	}
	if !ok || slices.Contains(parts, "") || slices.Contains(parts, ".") {
		return "", bad("leaves .plans/", fix)
	}
	if slices.Contains(plansReserved, parts[0]) {
		return "", bad("names the reserved path "+parts[0], "Move it to a path not named "+strings.Join(plansReserved, ", ")+", such as \".plans/trail\".")
	}
	walk := []string{".plans"}
	if r.Namespace != "" {
		walk = append(walk, r.Namespace)
	}
	at := base
	for _, part := range append(walk, parts...) {
		at = filepath.Join(at, part)
		info, err := os.Lstat(at)
		if errors.Is(err, os.ErrNotExist) {
			break
		}
		if err != nil {
			return "", err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return "", bad("passes through the symbolic link "+at, "Replace the link with a real folder, or point the key at one.")
		}
	}
	return filepath.Join(append([]string{r.PlansFolder}, parts...)...), nil
}

// TOML table headers, `[a.b]` or `[[a.b]]`, with bare keys only; a header line never holds a quote, so a line of an
// array of strings never reads as one.
var (
	plansTableHeader = regexp.MustCompile(`^\[\[?\s*([A-Za-z0-9_-]+(?:\s*\.\s*[A-Za-z0-9_-]+)*)\s*\]\]?\s*(?:#.*)?$`)
	plansKeyValue    = regexp.MustCompile(`^([A-Za-z0-9_-]+|"[^"\\]*")\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*(?:#.*)?$`)
)

// The [paths.shared] table of kitchen.config, in file order, as [key, value] pairs. Its values are plain strings,
// so this reads that table alone and refuses any line in it that is not `key = "string"`. A missing file has no
// shared paths.
func plansSharedRead(file string) ([][2]string, error) {
	data, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	badConfig := func(line int, why string) error {
		return refuse("bad-config", fmt.Sprintf("%s line %d: %s", file, line, why), "Write each [paths.shared] entry as key = \"path\".")
	}
	var out [][2]string
	in := false
	scan := bufio.NewScanner(bytes.NewReader(data))
	for n := 1; scan.Scan(); n++ {
		line := strings.TrimSpace(scan.Text())
		if m := plansTableHeader.FindStringSubmatch(line); m != nil {
			in = strings.Join(strings.Fields(strings.ReplaceAll(m[1], ".", " ")), ".") == plansSharedTable && !strings.HasPrefix(line, "[[")
			continue
		}
		if !in || line == "" || line[0] == '#' {
			continue
		}
		m := plansKeyValue.FindStringSubmatch(line)
		if m == nil {
			return nil, badConfig(n, "is not a key = \"string\" entry")
		}
		key, value := strings.Trim(m[1], `"`), m[2][1:len(m[2])-1]
		if m[2][0] == '"' {
			if value, err = strconv.Unquote(m[2]); err != nil {
				return nil, badConfig(n, "holds a string escape jstack cannot read")
			}
		}
		if slices.ContainsFunc(out, func(kv [2]string) bool { return kv[0] == key }) {
			return nil, badConfig(n, "repeats the key "+key)
		}
		out = append(out, [2]string{key, value})
	}
	return out, scan.Err()
}

// jstack plans where [--json]: the layout and resolved shared paths of the kitchen of the current checkout. A
// station resolves to its main checkout through the Git common folder.
func runPlansWhere(args []string) int {
	const verb = "plans where"
	asJSON := len(args) == 1 && args[0] == "--json"
	if len(args) > 1 || (len(args) == 1 && !asJSON) {
		fmt.Fprintln(os.Stderr, "usage: jstack plans where [--json]")
		return 2
	}
	report, err := func() (plansWhereReport, error) {
		host, err := initHostPaths()
		if err != nil {
			return plansWhereReport{}, err
		}
		cwd, err := os.Getwd()
		if err != nil {
			return plansWhereReport{}, err
		}
		code, err := initIdentity(cwd)
		if err != nil {
			return plansWhereReport{}, err
		}
		return plansWhere(context.Background(), code, filepath.Dir(host.Grants))
	}()
	exit, errs := 0, []problem(nil)
	if err != nil {
		var r refusal
		exit = 2
		if errors.As(err, &r) {
			exit = 3
		} else {
			r = refusal{"could-not-run", err.Error(), "Run it in a kitchen's checkout as your login user."}
		}
		errs = []problem{{r.Code, r.Message, r.Fix}}
	}
	var data any
	if err == nil {
		data = report
	}
	if asJSON {
		writeJSON(respond(verb, exit, data, errs, nil), "  ")
		return exit
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "jstack %s: %s\n  fix: %s\n", verb, errs[0].Message, errs[0].Fix)
		return exit
	}
	fmt.Printf("%s layout, plans in %s (Git root %s)\n", report.Layout, report.PlansFolder, report.PlansGitRoot)
	keys := make([]string, 0, len(report.Shared))
	for k := range report.Shared {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		fmt.Printf("  %s: %s\n", k, report.Shared[k])
	}
	return exit
}
