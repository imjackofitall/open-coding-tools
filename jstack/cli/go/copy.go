package main

import (
	"bytes"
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
	"slices"
	"strings"
	"syscall"
	"time"
	"unicode"
	"unicode/utf16"
)

const copyLockName = "jstack.lock"
const copyKitchenLock = "kitchen/" + copyLockName
const copyCheckoutLock = ".scratch/" + copyLockName
const copySkillsDir = ".omp/skills"

var copyParts = []string{"worker.md", "craft.md", "hooks", "git-hooks", "trail", "executive-chef", "cli", "orders", "invariants", "formal"}
var copyExtraParts = []string{
	"dashboard/core", "dashboard/app", "dashboard/bin", "dashboard/modules", "dashboard/package.json", "dashboard/tsconfig.json",
	"dashboard/next.config.ts", "dashboard/proxy.ts", "dashboard/vitest.config.ts", "dashboard/VERSION",
	"runtimes/omp/house-rules.ts", "runtimes/omp/todos.ts",
}

type copyOption struct {
	name, meta, help string
	optional         bool
}

type copyCommand struct {
	help string
	opts []copyOption
}

var copyKitchenOption = copyOption{"kitchen", "KITCHEN_DIR", "the kitchen's root", false}
var copyDryOption = copyOption{"dry-run", "", "say what would change and write nothing", true}
var copyCommands = map[string]copyCommand{
	"sync": {"copy jstack's shared parts and link its omp skills into the kitchen", []copyOption{
		{"from", "JSTACK_DIR", "the jstack folder", false}, {"to", "KITCHEN_DIR", "the kitchen's root", false},
		{"allow-uncommitted", "", "copy jstack's uncommitted changes too (jstack's own tests)", true}, copyDryOption,
	}},
	"check": {"report drift in copied files and managed skill links", []copyOption{copyKitchenOption}},
	"hooks": {"wire the copied gates into <kitchen>/.claude/settings.json, or git's into core.hooksPath", []copyOption{
		copyKitchenOption, {"runtime", "{claude-code,git}", "the agent runtime, or git for every one of them", false}, copyDryOption,
		{"operation", "ID", "the chef's operation ID, in a bound kitchen", true},
		{"owner", "ACCOUNT", "the Keychain account that signs, in a bound kitchen", true},
		{"signed", "FILE", "an envelope the chef signed, or - for stdin, in a bound kitchen", true},
	}},
}

func parseCLI(verb string, command copyCommand, args []string) (map[string]string, int) {
	usage := "usage: jstack " + verb
	options := map[string]string{"json": "", "help": ""}
	for _, opt := range command.opts {
		options[opt.name] = opt.meta
		flag := "--" + opt.name
		if opt.meta != "" {
			flag += " " + opt.meta
		}
		if opt.optional {
			flag = "[" + flag + "]"
		}
		usage += " " + flag
	}
	usage += " [--json]"
	fail := func(why string) (map[string]string, int) {
		fmt.Fprintf(os.Stderr, "%s\njstack: error: %s\n", usage, why)
		return nil, 2
	}
	values := make(map[string]string)
	var positional []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			positional = append(positional, args[i+1:]...)
			break
		}
		if strings.HasPrefix(arg, "--") {
			name, value, inline := strings.Cut(arg[2:], "=")
			meta, known := options[name]
			if !known {
				return fail(fmt.Sprintf("Unknown option '--%s'", name))
			}
			if meta == "" {
				if inline {
					return fail(fmt.Sprintf("Option '--%s' does not take an argument", name))
				}
			} else if !inline {
				if i+1 == len(args) {
					return fail(fmt.Sprintf("Option '--%s <value>' argument missing", name))
				}
				i++
				value = args[i]
				if len(value) > 1 && value[0] == '-' {
					return fail(fmt.Sprintf("Option '--%s' argument is ambiguous.\nDid you forget to specify the option argument for '--%s'?\nTo specify an option argument starting with a dash use '--%s=-XYZ'.", name, name, name))
				}
			}
			values[name] = value
		} else if len(arg) > 1 && arg[0] == '-' {
			for _, short := range arg[1:] {
				if short != 'h' {
					return fail(fmt.Sprintf("Unknown option '-%c'", short))
				}
				values["help"] = ""
			}
		} else {
			positional = append(positional, arg)
		}
	}
	if _, help := values["help"]; help {
		fmt.Printf("%s\n\n%s\n\n", usage, command.help)
		for _, opt := range command.opts {
			fmt.Printf("  --%-18s %s\n", opt.name, opt.help)
		}
		fmt.Printf("  --%-18s print the envelope (CONTRACT.md)\n", "json")
		return nil, 0
	}
	var missing []string
	for _, opt := range command.opts {
		if _, given := values[opt.name]; !given && !opt.optional {
			missing = append(missing, "--"+opt.name)
		}
	}
	if len(missing) > 0 {
		return fail("the following arguments are required: " + strings.Join(missing, ", "))
	}
	if len(positional) > 0 {
		return fail("unrecognized arguments: " + strings.Join(positional, " "))
	}
	return values, 0
}

func runCopyCLI(args []string) int {
	return runCopyCLIWithApproval(args, initOpenApprovedAdoption)
}

func runCopyCLIWithApproval(args []string, requireCheckout func(string) (*adoptionJournal, error)) int {
	verb := args[0]
	values, code := parseCLI(verb, copyCommands[verb], args[1:])
	if values == nil {
		return code
	}
	_, dry := values["dry-run"]
	target := values["kitchen"]
	if verb == "sync" {
		target = values["to"]
	}
	kitchen := copyAbs(target)
	runtime := values["runtime"]
	if verb == "hooks" && runtime != "git" && runtime != "claude-code" {
		fmt.Fprintf(os.Stderr, "usage: jstack hooks --kitchen KITCHEN_DIR --runtime {claude-code,git} [--dry-run] [--json]\njstack: error: argument --runtime: invalid choice: '%s' (choose from claude-code, git)\n", runtime)
		return 2
	}
	var env envelope
	var err error
	var journal *adoptionJournal
	// In a bound kitchen git's hooks path is the chef's signed operation. claude-code and a dry run are unchanged.
	chef := chefCLIArgs{verb: "hooks git", operation: values["operation"], owner: values["owner"], signed: values["signed"]}
	bound := false
	if c, idErr := initIdentity(kitchen); idErr == nil && verb == "hooks" && runtime == "git" && !dry {
		if bound, err = chefCLIBound(c.Common, "jstack hooks --runtime git"); err != nil {
			env, err = chefCLIFailed(verb, err), nil
		}
	}
	switch {
	case env.Exit != 0:
	case bound && chefCLICheck(chef, nil) != nil:
		env = chefCLIFailed(verb, refuse("unsigned", "In a bound kitchen jstack hooks --runtime git is the chef's signed operation, so it needs --operation and a signature; nothing changed",
			"jstack hooks --kitchen "+shellQuote(kitchen)+" --runtime git --operation ID --owner ACCOUNT"))
	case !bound && !dry && chef.operation+chef.owner+chef.signed != "":
		fmt.Fprintln(os.Stderr, "jstack: error: --operation, --owner and --signed sign jstack hooks --runtime git in a bound kitchen only")
		return 2
	}
	if verb != "check" && !dry && env.Exit == 0 {
		if j, denied := requireCheckout(kitchen); denied != nil {
			env = copyOneError(verb, 3, nil, "checkout-approval-required", denied.Error(), "run the local jstack init --help; approve "+shellQuote(kitchen)+" before writing")
		} else {
			journal = j
			defer journal.close()
			if journal != nil {
				kitchen = journal.checkout.Name()
			}
		}
	}
	if env.Exit == 0 {
		switch verb {
		case "sync":
			_, allow := values["allow-uncommitted"]
			env, err = copySync(copyAbs(values["from"]), kitchen, allow, dry, journal)
		case "check":
			env, err = copyCheck(kitchen)
		case "hooks":
			switch runtime {
			case "git":
				if bound {
					env = chefHooksCLI(kitchen, journal, chef)
					env.Verb = verb
				} else {
					env, err = copyGitHooks(kitchen, dry, journal)
				}
			case "claude-code":
				env, err = copyClaudeHooks(kitchen, dry, journal)
			}
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if _, asJSON := values["json"]; asJSON {
		err = copyWriteJSON(os.Stdout, env)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
	} else {
		copyPrint(env)
	}
	return env.Exit
}

func copyAbs(path string) string {
	abs, err := filepath.Abs(path)
	if err != nil {
		return path
	}
	return abs
}

// Requirement: SYNC-1 A copy edited in place is refused, never overwritten
// check MUST refuse and name each copied file that differs from jstack.lock or is gone.
// sync MUST refuse, writing nothing, rather than copy over a local edit.
// Scenario: WHEN a kitchen's copy of a gate is edited THEN check and sync refuse and the edit stays.
// Relied on: SYNC-1 an edit in place is refused and never overwritten
//
// Requirement: SYNC-2 Only committed jstack is copied
// sync MUST refuse when jstack's shared parts have uncommitted changes, copying nothing.
// Scenario: WHEN a shared part has an uncommitted edit THEN sync refuses and the kitchen is untouched.
// Relied on: SYNC-2 an uncommitted jstack is refused and nothing copied
//
// Requirement: SYNC-3 A dry run lists the change and writes nothing
// sync --dry-run SHALL list what it would add, change and remove, and any refusal, and MUST NOT write.
// Scenario: WHEN a dry run follows a change in jstack THEN it lists the change and the kitchen and lock stay as they were.
// Relied on: SYNC-3 a dry run lists the change and writes nothing
//
// Requirement: SYNC-4 The kitchen's own display files are never written
// sync MUST NOT write the kitchen's dash.config.ts, adapters/ or modules/<kitchen>/.
// Scenario: WHEN jstack's display core changes THEN sync updates it and the kitchen's own files stay as they were.
// Relied on: SYNC-4 the display lands in dashboard/ and the kitchen's files are never touched

// Requirement: SYNC-5 Every gate is wired once under its matcher, and nothing else moves
// hooks SHALL wire every gate jstack ships under its event and matcher, leave every other entry in
// settings.json alone, and change nothing on a second run.
// Scenario: WHEN hooks runs twice on a settings file with the kitchen's own hooks THEN each gate is there once and the rest is unchanged.
// Relied on: SYNC-5 wires every gate under its matcher once and leaves the rest
//
// Requirement: SYNC-6 The git gates are wired as core.hooksPath, and the kitchen's own hooks still run
// hooks --runtime git SHALL set core.hooksPath to the kitchen's gate directory and preserve the replaced path
// in jstack.hooks.chain so those hooks still run after jstack's. A second run changes nothing.
// Scenario: WHEN a kitchen with its own .githooks runs hooks --runtime git twice THEN core.hooksPath is kitchen/git-hooks and .githooks still runs.
// Relied on: SYNC-6 wires git's hooks path once and keeps the kitchen's own hooks running
//
// Requirement: SYNC-7 The synced display loads from what sync copies
// The display SHALL import only from dashboard/, which sync copies to the kitchen's dashboard/, never from another
// part of jstack, which sync puts under kitchen/, so a kitchen's display finds every module it imports.
// Scenario: WHEN the real jstack is synced into a throwaway repo THEN dash init loads its config and the type check passes.
// Relied on: SYNC-7 the real jstack synced into a throwaway repo, checked, then dash init, stop and a type check
//
// Requirement: KT-5 A kitchen can use jstack's skills without losing its own
// sync SHALL link shipped skills relatively, leave existing links and kitchen entries alone, and report collisions.
// check MUST name managed links that are missing or stale.
// Relied on: TestSkillsLink
// Relied on: TestSkillsIdempotent
// Relied on: TestSkillsKeep
// Relied on: TestSkillsCheck

func copySelf() string {
	exe, _ := os.Executable()
	return shellQuote(exe)
}

func copySource(path string) source {
	return source{Source: path, ReadAt: time.Now().UTC().Format("2006-01-02T15:04:05+00:00")}
}

func copyMissingSync(kitchen string) string {
	return copySelf() + " sync --from <jstack dir> --to " + shellQuote(kitchen)
}

func copySyncCommand(src, kitchen string) string {
	return copySelf() + " sync --from " + shellQuote(src) + " --to " + shellQuote(kitchen)
}

func copyDest(rel string) string {
	switch {
	case rel == "runtimes/omp/todos.ts":
		return ".omp/extensions/jstack-todos.ts"
	case strings.HasPrefix(rel, "runtimes/omp/"):
		return ".omp/extensions/" + filepath.Base(rel)
	case strings.HasPrefix(rel, "dashboard/"):
		return rel
	default:
		return "kitchen/" + rel
	}
}

func copyEdited(kitchen, rel, src string) problem {
	dest := copyDest(rel)
	return problem{Code: "edited-in-place", Message: dest + " differs from " + copyLockName + "; land the change in jstack first",
		Fix: "cp " + shellQuote(filepath.Join(kitchen, dest)) + " " + shellQuote(filepath.Join(src, rel))}
}

func copyOneError(verb string, code int, sources []source, name, message, fix string) envelope {
	return respond(verb, code, nil, []problem{{Code: name, Message: message, Fix: fix}}, sources)
}

func copyIsFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}

func copyHash(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func copyDiscover(src string) (map[string]string, []string, error) {
	files := make(map[string]string)
	var parts []string
	add := func(rel string) error {
		hash, err := copyHash(filepath.Join(src, rel))
		if err == nil {
			files[rel] = hash
		}
		return err
	}
	var walk func(string) error
	walk = func(rel string) error {
		dir, err := os.ReadDir(filepath.Join(src, rel))
		if err != nil {
			return err
		}
		for _, entry := range dir {
			name := entry.Name()
			if name == ".DS_Store" || name == "node_modules" || name == ".next" ||
				(strings.HasPrefix(rel, "dashboard/") && (strings.HasSuffix(name, ".test.ts") || strings.HasSuffix(name, ".test.tsx"))) {
				continue
			}
			child := rel + "/" + name
			switch {
			case entry.IsDir():
				if err := walk(child); err != nil {
					return err
				}
			case entry.Type().IsRegular(), entry.Type()&os.ModeSymlink != 0 && copyIsFile(filepath.Join(src, child)):
				if err := add(child); err != nil {
					return err
				}
			}
		}
		return nil
	}
	for _, part := range slices.Concat(copyParts, copyExtraParts) {
		info, err := os.Stat(filepath.Join(src, part))
		if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
			continue
		}
		if err != nil {
			return nil, nil, err
		}
		parts = append(parts, part)
		switch {
		case info.IsDir():
			err = walk(part)
		case info.Mode().IsRegular():
			err = add(part)
		}
		if err != nil {
			return nil, nil, err
		}
	}
	return files, parts, nil
}

func copyGit(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", append([]string{"--no-optional-locks", "-C", dir}, args...)...)
	// Git's config must belong to dir, not to a checkout or config file selected by the caller's environment.
	cmd.Env = slices.DeleteFunc(os.Environ(), func(e string) bool { return strings.HasPrefix(e, "GIT_") })
	out, err := cmd.Output()
	return string(out), err
}

func copyDiscoverSkills(src string) ([]string, error) {
	dir := filepath.Join(src, "skills")
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var names []string
	for _, entry := range entries {
		if entry.IsDir() && copyIsFile(filepath.Join(dir, entry.Name(), "SKILL.md")) {
			names = append(names, entry.Name())
		}
	}
	return names, nil
}

// A station may share .omp with its checkout. Never write through that link.
func copySkillBlocker(kitchen string) (string, error) {
	for _, rel := range []string{".omp", copySkillsDir} {
		info, err := os.Lstat(filepath.Join(kitchen, rel))
		if errors.Is(err, fs.ErrNotExist) {
			return "", nil
		}
		if err != nil {
			return "", err
		}
		if !info.IsDir() {
			return rel, nil
		}
	}
	return "", nil
}

func copySkillTarget(src, kitchen string) (string, error) {
	return filepath.Rel(filepath.Join(kitchen, copySkillsDir), filepath.Join(src, "skills"))
}

func copySkillState(path, want string) (present, correct bool, err error) {
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	if info.Mode()&os.ModeSymlink == 0 {
		return true, false, nil
	}
	got, err := os.Readlink(path)
	return true, filepath.Clean(got) == want && copyIsFile(filepath.Join(path, "SKILL.md")), err
}

type copyLock struct {
	Files   map[string]string `json:"files"`
	From    string            `json:"from"`
	Skills  []string          `json:"skills"`
	Version any               `json:"version"`
}

func copyReadLock(path string) (copyLock, []byte, error) {
	var lock copyLock
	data, err := os.ReadFile(path)
	if err != nil {
		return lock, nil, err
	}
	if err := json.Unmarshal(data, &lock); err != nil {
		return lock, nil, err
	}
	if lock.Files == nil {
		return lock, nil, errors.New("it has no files")
	}
	dests := make(map[string]bool, len(lock.Files))
	for _, rel := range copyKeys(lock.Files) {
		dest := copyDest(rel)
		if !filepath.IsLocal(rel) || rel == "." || filepath.Clean(rel) != rel || strings.ContainsRune(rel, 0) || dests[dest] ||
			dest == "kitchen/"+copyLockName || strings.HasPrefix(dest, "dashboard/adapters/") || dest == "dashboard/dash.config.ts" {
			return lock, nil, fmt.Errorf("unsafe path %q in %s", rel, copyLockName)
		}
		dests[dest] = true
	}
	for _, name := range lock.Skills {
		if !filepath.IsLocal(name) || filepath.Base(name) != name || name == "." || strings.ContainsRune(name, 0) {
			return lock, nil, fmt.Errorf("unsafe skill %q in %s", name, copyLockName)
		}
	}
	return lock, data, nil
}

func copyKeys[V any](items map[string]V) []string {
	keys := make([]string, 0, len(items))
	for key := range items {
		keys = append(keys, key)
	}
	copySort(keys)
	return keys
}

// JavaScript compares UTF-16 code units, including in lock key order.
func copySort(words []string) {
	slices.SortFunc(words, func(a, b string) int {
		if strings.IndexFunc(a, func(r rune) bool { return r > 0xffff }) >= 0 || strings.IndexFunc(b, func(r rune) bool { return r > 0xffff }) >= 0 {
			return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
		}
		return strings.Compare(a, b)
	})
}

func copyASCII(data []byte) []byte {
	if bytes.IndexFunc(data, func(r rune) bool { return r >= 0x7f }) < 0 {
		return data
	}
	var escaped strings.Builder
	for _, r := range string(data) {
		switch {
		case r < 0x7f:
			escaped.WriteByte(byte(r))
		case r <= 0xffff:
			fmt.Fprintf(&escaped, `\u%04x`, r)
		default:
			a, b := utf16.EncodeRune(r)
			fmt.Fprintf(&escaped, `\u%04x\u%04x`, a, b)
		}
	}
	return []byte(escaped.String())
}

func copyWriteJSON(out io.Writer, value any) error {
	data, err := jsonBytes(value, "  ")
	if err != nil {
		return err
	}
	_, err = out.Write(copyASCII(data))
	return err
}

func copyReadError(path string, err error) string {
	var failure *fs.PathError
	if errors.As(err, &failure) {
		switch {
		case errors.Is(err, fs.ErrNotExist):
			return "ENOENT: no such file or directory, " + failure.Op + " '" + path + "'"
		case errors.Is(err, fs.ErrPermission):
			return "EACCES: permission denied, " + failure.Op + " '" + path + "'"
		case errors.Is(err, syscall.EISDIR):
			return "EISDIR: illegal operation on a directory, " + failure.Op + " '" + path + "'"
		}
	}
	return err.Error()
}

type copyCheckData struct {
	Version any      `json:"version"`
	Files   int      `json:"files"`
	Drifted []string `json:"drifted"`
}

func copyCheck(kitchen string) (envelope, error) {
	lockRel := copyKitchenLock
	exists, err := copyDestination(kitchen, lockRel)
	if err == nil && !exists {
		if checkoutLock, _ := copyDestination(kitchen, copyCheckoutLock); checkoutLock {
			lockRel = copyCheckoutLock
		}
	}
	path := filepath.Join(kitchen, lockRel)
	sources := []source{copySource(path)}
	var lock copyLock
	if err == nil {
		lock, _, err = copyReadLock(path)
	}
	if err != nil {
		return copyOneError("check", 2, sources, "no-lock", "cannot read "+path+": "+copyReadError(path, err), copyMissingSync(kitchen)), nil
	}
	src := "<jstack dir>"
	if lock.From != "" {
		src = filepath.Join(kitchen, lock.From)
	}
	var problems []problem
	drifted := []string{}
	for _, rel := range copyKeys(lock.Files) {
		dest := copyDest(rel)
		file := filepath.Join(kitchen, dest)
		exists, err := copyDestination(kitchen, dest)
		if err != nil {
			problems = append(problems, problem{Code: "edited-in-place", Message: err.Error(), Fix: "ls -ld " + shellQuote(filepath.Dir(file)) + " " + shellQuote(file)})
		} else if !exists {
			problems = append(problems, problem{Code: "deleted-in-place", Message: dest + " is in " + copyLockName + " but missing", Fix: copySyncCommand(src, kitchen)})
		} else if got, err := copyHash(file); err != nil {
			return envelope{}, err
		} else if got != lock.Files[rel] {
			problems = append(problems, copyEdited(kitchen, rel, src))
		} else {
			continue
		}
		drifted = append(drifted, dest)
	}
	if len(lock.Skills) != 0 {
		base, err := copySkillTarget(src, kitchen)
		if err != nil {
			return envelope{}, err
		}
		blocker, err := copySkillBlocker(kitchen)
		if err != nil {
			return envelope{}, err
		}
		for _, name := range lock.Skills {
			rel := filepath.Join(copySkillsDir, name)
			state := "stale"
			fix := copySyncCommand(src, kitchen)
			if blocker == "" {
				present, correct, err := copySkillState(filepath.Join(kitchen, rel), filepath.Join(base, name))
				if err != nil {
					return envelope{}, err
				}
				if correct {
					continue
				}
				if !present {
					state = "missing"
				}
			}
			if state == "stale" {
				entry := rel
				if blocker != "" {
					entry = blocker
				}
				fix = "move " + shellQuote(entry) + " aside, then run " + fix
			}
			drifted = append(drifted, rel)
			problems = append(problems, problem{Code: state + "-skill-link", Message: rel + " is " + state, Fix: fix})
		}
	}
	exit := 0
	if len(problems) > 0 {
		exit = 3
	}
	return respond("check", exit, copyCheckData{lock.Version, len(lock.Files), drifted}, problems, sources), nil
}

type copySyncData struct {
	Version   string   `json:"version"`
	Added     []string `json:"added"`
	Changed   []string `json:"changed"`
	Removed   []string `json:"removed"`
	Unchanged int      `json:"unchanged"`
	DryRun    bool     `json:"dryRun"`
	Linked    []string `json:"linked,omitempty"`
	Kept      []string `json:"kept,omitempty"`
}

func copySync(src, kitchen string, allowUncommitted, dry bool, journal *adoptionJournal) (envelope, error) {
	sources := []source{copySource(src)}
	if st, err := os.Stat(kitchen); err != nil || !st.IsDir() {
		return copyOneError("sync", 2, sources, "no-kitchen", kitchen+" is not a directory", "mkdir -p "+shellQuote(kitchen)), nil
	}
	var next map[string]string
	parts := []string{"skills"}
	// The source checkout already contains the shared parts.
	lockRel := copyCheckoutLock
	if src != filepath.Join(kitchen, "jstack") {
		lockRel = copyKitchenLock
		files, copiedParts, err := copyDiscover(src)
		if err != nil {
			return envelope{}, err
		}
		next = files
		parts = append(parts, copiedParts...)
	}
	skills, err := copyDiscoverSkills(src)
	if err != nil {
		return envelope{}, err
	}
	if len(next) == 0 && len(skills) == 0 {
		return copyOneError("sync", 2, sources, "no-jstack", src+" has neither shared files nor skills", copySyncCommand("<jstack dir>", kitchen)), nil
	}
	if !allowUncommitted {
		dirty, err := copyGit(src, append([]string{"status", "--porcelain", "--untracked-files=all", "--"}, parts...)...)
		if err == nil && strings.TrimSpace(dirty) != "" {
			lines := strings.Split(strings.TrimSuffix(dirty, "\n"), "\n")
			for i, line := range lines {
				lines[i] = line[3:]
			}
			return copyOneError("sync", 3, sources, "jstack-uncommitted", src+" has uncommitted changes: "+strings.Join(lines, ", "), "git -C "+shellQuote(src)+" status --short"), nil
		}
	}
	lockPath := filepath.Join(kitchen, lockRel)
	if _, err := copyDestination(kitchen, lockRel); err != nil {
		return copyOneError("sync", 3, sources, "kitchen-file-in-the-way", err.Error(), "ls -ld "+shellQuote(filepath.Dir(lockPath))+" "+shellQuote(lockPath)), nil
	}
	old, oldBytes, err := copyReadLock(lockPath)
	if err == nil {
		sources = append(sources, copySource(lockPath))
	} else if !errors.Is(err, fs.ErrNotExist) {
		return envelope{}, err
	}

	keys := make(map[string]struct{}, len(old.Files)+len(next))
	for rel := range old.Files {
		keys[rel] = struct{}{}
	}
	for rel := range next {
		keys[rel] = struct{}{}
	}
	deltas := copySyncData{Added: []string{}, Changed: []string{}, Removed: []string{}, DryRun: dry}
	var problems []problem
	var update []string
	for _, rel := range copyKeys(keys) {
		dest := copyDest(rel)
		f := filepath.Join(kitchen, dest)
		before, was := old.Files[rel]
		after, will := next[rel]
		exists, err := copyDestination(kitchen, dest)
		if err != nil {
			problems = append(problems, problem{Code: "kitchen-file-in-the-way", Message: err.Error(), Fix: "ls -ld " + shellQuote(filepath.Dir(f)) + " " + shellQuote(f)})
			continue
		}
		if exists {
			have, err := copyHash(f)
			if err != nil {
				return envelope{}, err
			}
			if have != before && have != after {
				if was {
					problems = append(problems, copyEdited(kitchen, rel, src))
				} else {
					problems = append(problems, problem{Code: "kitchen-file-in-the-way", Message: dest + " is the kitchen's own file and jstack now ships one there", Fix: "mv " + shellQuote(f) + " " + shellQuote(f+".kitchen")})
				}
				continue
			}
			if will && have != after {
				update = append(update, rel)
			}
		} else if will {
			update = append(update, rel)
		}
		switch {
		case !was:
			deltas.Added = append(deltas.Added, rel)
		case !will:
			deltas.Removed = append(deltas.Removed, rel)
		case before != after:
			deltas.Changed = append(deltas.Changed, rel)
		default:
			deltas.Unchanged++
		}
	}
	if len(problems) != 0 {
		return respond("sync", 3, nil, problems, sources), nil
	}
	var managed []string
	var skillTarget string
	if len(skills) != 0 {
		skillTarget, err = copySkillTarget(src, kitchen)
		if err != nil {
			return envelope{}, err
		}
		blocker, err := copySkillBlocker(kitchen)
		if err != nil {
			return envelope{}, err
		}
		if blocker != "" {
			deltas.Kept = append(deltas.Kept, blocker)
		}
		for _, name := range skills {
			rel := filepath.Join(copySkillsDir, name)
			present, correct := true, false
			if blocker == "" {
				present, correct, err = copySkillState(filepath.Join(kitchen, rel), filepath.Join(skillTarget, name))
				if err != nil {
					return envelope{}, err
				}
				if !present {
					deltas.Linked = append(deltas.Linked, rel)
				} else if !correct {
					deltas.Kept = append(deltas.Kept, rel)
				}
			}
			if !present || correct || slices.Contains(old.Skills, name) {
				managed = append(managed, name)
			}
		}
	}
	if vfile := filepath.Join(src, "VERSION"); copyIsFile(vfile) {
		data, err := os.ReadFile(vfile)
		if err != nil {
			return envelope{}, err
		}
		deltas.Version = copyTrim(string(data))
	} else {
		var listing strings.Builder
		listing.WriteByte('{')
		for i, key := range copyKeys(next) {
			if i != 0 {
				listing.WriteString(", ")
			}
			escaped, err := jsonBytes(key, "")
			if err != nil {
				return envelope{}, err
			}
			listing.Write(bytes.TrimSuffix(escaped, []byte{'\n'}))
			fmt.Fprintf(&listing, ": \"%s\"", next[key])
		}
		listing.WriteByte('}')
		hash := sha256.Sum256(copyASCII([]byte(listing.String())))
		deltas.Version = "sha256:" + hex.EncodeToString(hash[:6])
	}
	if !dry {
		from, err := filepath.Rel(kitchen, src)
		if err != nil {
			return envelope{}, err
		}
		var lock bytes.Buffer
		files := make(copyObject, 0, len(next))
		for _, rel := range copyKeys(next) {
			files = append(files, copyProperty{rel, next[rel]})
		}
		record := copyObject{{"files", files}, {"from", from}}
		if len(managed) != 0 {
			record = append(record, copyProperty{"skills", managed})
		}
		record = append(record, copyProperty{"version", deltas.Version})
		if err := copyWriteJSON(&lock, record); err != nil {
			return envelope{}, err
		}
		lockChanged := !bytes.Equal(oldBytes, lock.Bytes())
		var lockMode fs.FileMode
		if journal != nil {
			plan := make(map[string]adoptionStamp, len(update)+len(deltas.Removed)+len(deltas.Linked)+1)
			for _, rel := range update {
				st, err := os.Stat(filepath.Join(src, rel))
				if err != nil {
					return envelope{}, err
				}
				plan[copyDest(rel)] = adoptionStamp{Kind: "file", Mode: st.Mode().Perm(), Value: next[rel]}
			}
			for _, rel := range deltas.Removed {
				plan[copyDest(rel)] = adoptionStamp{}
			}
			for _, rel := range deltas.Linked {
				plan[rel] = adoptionStamp{Kind: "link", Value: filepath.Join(skillTarget, filepath.Base(rel))}
			}
			if lockChanged {
				lockMode, err = journal.mode(lockRel)
				if err != nil {
					return envelope{}, err
				}
				plan[lockRel] = adoptionFile(lockMode, lock.Bytes())
			}
			if err := journal.record(plan, nil); err != nil {
				return envelope{}, err
			}
		}
		for _, rel := range update {
			from := filepath.Join(src, rel)
			in, err := os.Open(from)
			if err != nil {
				return envelope{}, err
			}
			info, err := in.Stat()
			if err == nil {
				err = copyReplace(filepath.Join(kitchen, copyDest(rel)), info.Mode().Perm(), true, in)
			}
			in.Close()
			if err != nil {
				return envelope{}, err
			}
		}
		for _, rel := range deltas.Removed {
			if err := os.Remove(filepath.Join(kitchen, copyDest(rel))); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return envelope{}, err
			}
		}
		if len(deltas.Linked) != 0 {
			if err := os.MkdirAll(filepath.Join(kitchen, copySkillsDir), 0777); err != nil {
				return envelope{}, err
			}
			for _, rel := range deltas.Linked {
				if err := os.Symlink(filepath.Join(skillTarget, filepath.Base(rel)), filepath.Join(kitchen, rel)); err != nil {
					return envelope{}, err
				}
			}
		}
		if lockChanged {
			if err := copyReplace(lockPath, lockMode, journal != nil, &lock); err != nil {
				return envelope{}, err
			}
		}
	}
	return respond("sync", 0, deltas, nil, sources), nil
}

func copyTrim(s string) string {
	return strings.TrimFunc(s, func(r rune) bool {
		return r == '\ufeff' || r != '\u0085' && unicode.IsSpace(r)
	})
}

// Refuse symlinks and non-file destinations before any copy or deletion.
func copyDestination(kitchen, rel string) (bool, error) {
	parts := strings.Split(rel, "/")
	path := kitchen
	for i, part := range parts {
		path = filepath.Join(path, part)
		info, err := os.Lstat(path)
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if i == len(parts)-1 && info.Mode().IsRegular() {
			return true, nil
		}
		if i == len(parts)-1 || !info.IsDir() {
			return false, fmt.Errorf("%s is in the way of %s", path, rel)
		}
	}
	return false, nil
}

func copyReplace(path string, mode fs.FileMode, exactMode bool, content io.Reader) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0777); err != nil {
		return err
	}
	staging, err := os.MkdirTemp(dir, ".jstack-tmp-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(staging)
	tmp, err := os.OpenFile(filepath.Join(staging, "file"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0666)
	if err != nil {
		return err
	}
	_, err = io.Copy(tmp, content)
	if err == nil && exactMode {
		err = tmp.Chmod(mode)
	}
	closeErr := tmp.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(tmp.Name(), path)
}

func copyPrint(env envelope) {
	switch d := env.Data.(type) {
	case copySyncData:
		for i, paths := range [][]string{d.Added, d.Changed, d.Removed} {
			for _, path := range paths {
				fmt.Printf("%-8s %s\n", []string{"added", "changed", "removed"}[i], copyDest(path))
			}
		}
		for _, path := range d.Linked {
			fmt.Printf("linked   %s\n", path)
		}
		for _, path := range d.Kept {
			fmt.Printf("kept     %s (already exists)\n", path)
		}
		fmt.Printf("jstack %s: %d added, %d changed, %d removed, %d unchanged%s\n", d.Version, len(d.Added), len(d.Changed), len(d.Removed), d.Unchanged, copyDryText(d.DryRun))
	case copyCheckData:
		if env.Ok {
			version := d.Version
			if version == nil {
				version = "null"
			}
			fmt.Printf("jstack %v: %d copied files match %s\n", version, d.Files, copyLockName)
		}
	case opReply:
		if env.Ok {
			fmt.Printf("jstack %s: done, operation %s\n", env.Verb, d.ID)
		}
	case copyGitData:
		state := "is already"
		if d.Changed {
			state = "is now"
			if d.DryRun {
				state = "would be"
			}
		}
		chain := ""
		if d.Chain != nil {
			chain = "; " + *d.Chain + " still runs after it"
		}
		fmt.Printf("core.hooksPath %s %s%s%s\n", state, d.HooksPath, chain, copyDryText(d.DryRun))
	case copyClaudeData:
		for _, added := range d.Added {
			matcher := "(every reply)"
			if added.Matcher != nil {
				matcher = *added.Matcher
			}
			fmt.Printf("added    %s %s: %s\n", added.Event, matcher, added.Gate)
		}
		fmt.Printf("%s: %d gates added, %d already wired%s\n", d.Settings, len(d.Added), len(d.Wired), copyDryText(d.DryRun))
	}
	for _, problem := range env.Errors {
		fmt.Fprintf(os.Stderr, "%s: %s\n  fix: %s\n", problem.Code, problem.Message, problem.Fix)
	}
}

func copyDryText(dry bool) string {
	if dry {
		return " (dry run, nothing written)"
	}
	return ""
}
