package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strconv"
)

const copyWrites = "Bash|Write|Edit|MultiEdit|NotebookEdit"

var copyGates = []struct{ name, event, matcher string }{
	{"archive-not-delete", "PreToolUse", "Bash"},
	{"invariants-commit", "PreToolUse", "Bash"},
	{"keep-paths-in-repo", "PreToolUse", copyWrites},
	{"no-in-place-edits", "PreToolUse", "Bash"},
	{"no-paid-route", "PreToolUse", copyWrites},
	{"no-scratch-scripts", "PreToolUse", "Bash"},
	{"no-telemetry", "PreToolUse", copyWrites},
	{"orders-check", "PostToolUse", copyWrites},
	{"relative-paths", "PreToolUse", "Bash"},
	{"scoped-searches", "PreToolUse", "Bash"},
	{"status-claim", "Stop", ""},
}

type copyGateAdded struct {
	Gate    string  `json:"gate"`
	Event   string  `json:"event"`
	Matcher *string `json:"matcher"`
}

type copyClaudeData struct {
	Runtime  string          `json:"runtime"`
	Settings string          `json:"settings"`
	Added    []copyGateAdded `json:"added"`
	Wired    []string        `json:"wired"`
	DryRun   bool            `json:"dryRun"`
}

func copyClaudeHooks(kitchen string, dry bool, journal *adoptionJournal) (envelope, error) {
	gatesDir := filepath.Join(kitchen, "kitchen", "hooks")
	file := filepath.Join(kitchen, ".claude", "settings.json")
	sources := []source{copySource(gatesDir)}
	var present []int
	for i, gate := range copyGates {
		if copyIsFile(filepath.Join(gatesDir, gate.name+".sh")) {
			present = append(present, i)
		}
	}
	if len(present) == 0 {
		return copyOneError("hooks", 2, sources, "no-gates", gatesDir+" has none of jstack's gates", copyMissingSync(kitchen)), nil
	}
	deltas := copyClaudeData{"claude-code", file, []copyGateAdded{}, []string{}, dry}
	settings, err := copyReadSettings(kitchen, file, &sources)
	if err == nil {
		err = copyMergeHooks(settings, present, &deltas)
	}
	if err != nil {
		fix := `bun --no-install --no-env-file -e 'JSON.parse(require("fs").readFileSync(process.argv.at(-1), "utf8"))' ` + shellQuote(file)
		return copyOneError("hooks", 2, sources, "bad-settings", "cannot merge into "+file+": "+copyReadError(file, err), fix), nil
	}
	if len(deltas.Added) > 0 && !dry {
		var output bytes.Buffer
		if err := copyWriteJSON(&output, settings); err != nil {
			return envelope{}, err
		}
		var mode fs.FileMode
		if journal != nil {
			const rel = ".claude/settings.json"
			mode, err = journal.mode(rel)
			if err != nil {
				return envelope{}, err
			}
			if err := journal.record(map[string]adoptionStamp{rel: adoptionFile(mode, output.Bytes())}, nil); err != nil {
				return envelope{}, err
			}
		}
		if err := copyReplace(file, mode, journal != nil, &output); err != nil {
			return envelope{}, err
		}
	}
	return respond("hooks", 0, deltas, nil, sources), nil
}

func copyReadSettings(kitchen, path string, sources *[]source) (*copyObject, error) {
	present, err := copyDestination(kitchen, ".claude/settings.json")
	if err != nil {
		return nil, err
	}
	if !present {
		return &copyObject{}, nil
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	d := json.NewDecoder(file)
	d.UseNumber()
	value, err := copyDecodeJSON(d)
	if err != nil {
		return nil, err
	}
	if _, err := d.Token(); err != io.EOF {
		if err == nil {
			err = errors.New("unexpected data after JSON value")
		}
		return nil, err
	}
	*sources = append(*sources, copySource(path))
	return copyAsObject(value, "settings")
}

func copyAsObject(value any, name string) (*copyObject, error) {
	object, ok := value.(*copyObject)
	if !ok {
		return nil, fmt.Errorf("%s is not an object", name)
	}
	return object, nil
}

func copyMergeHooks(settings *copyObject, present []int, deltas *copyClaudeData) error {
	object := settings.get("hooks")
	if object == nil {
		object = &copyObject{}
		settings.set("hooks", object)
	}
	byEvent, err := copyAsObject(object, "hooks")
	if err != nil {
		return err
	}
	for _, i := range present {
		gate := copyGates[i]
		key := "hooks." + gate.event
		list := byEvent.get(gate.event)
		if list == nil {
			list = []any{}
		}
		entries, ok := list.([]any)
		if !ok {
			return fmt.Errorf("%s is not a list", key)
		}
		var entry *copyObject
		for _, value := range entries {
			e, err := copyAsObject(value, "a "+key+" entry")
			if err != nil {
				return err
			}
			matcher := e.get("matcher")
			if gate.matcher != "" && matcher == gate.matcher || gate.matcher == "" && copyFalsy(matcher) {
				entry = e
				break
			}
		}
		if entry == nil {
			entry = &copyObject{}
			if gate.matcher != "" {
				entry.set("matcher", gate.matcher)
			}
			entry.set("hooks", []any{})
			byEvent.set(gate.event, append(entries, entry))
		}
		hooks, ok := entry.get("hooks").([]any)
		if !ok {
			return fmt.Errorf("%s[].hooks is not a list", key)
		}
		command := "$CLAUDE_PROJECT_DIR/kitchen/hooks/" + gate.name + ".sh"
		if slices.ContainsFunc(hooks, func(value any) bool {
			hook, ok := value.(*copyObject)
			return ok && hook.get("command") == command
		}) {
			deltas.Wired = append(deltas.Wired, gate.name)
			continue
		}
		hook := &copyObject{{"type", "command"}, {"command", command}}
		entry.set("hooks", append(hooks, hook))
		deltas.Added = append(deltas.Added, copyGateAdded{gate.name, gate.event, copyNullable(gate.matcher)})
	}
	return nil
}

func copyFalsy(value any) bool {
	switch value := value.(type) {
	case nil:
		return true
	case bool:
		return !value
	case string:
		return value == ""
	case float64:
		return value == 0
	default:
		return false
	}
}

// Settings are rewritten only if a gate is added, with existing property order intact.
type copyProperty struct {
	name  string
	value any
}
type copyObject []copyProperty

func (o *copyObject) get(name string) any {
	for _, property := range *o {
		if property.name == name {
			return property.value
		}
	}
	return nil
}

func (o *copyObject) set(name string, value any) {
	for i := range *o {
		if (*o)[i].name == name {
			(*o)[i].value = value
			return
		}
	}
	*o = append(*o, copyProperty{name, value})
}

func copyIndexKey(name string) uint64 {
	const notIndex = 1<<32 - 1
	n, err := strconv.ParseUint(name, 10, 32)
	if err != nil || name != strconv.FormatUint(n, 10) {
		return notIndex
	}
	return n
}

func (o copyObject) MarshalJSON() ([]byte, error) {
	var output bytes.Buffer
	ordered := slices.Clone(o)
	slices.SortStableFunc(ordered, func(a, b copyProperty) int {
		return int(int64(copyIndexKey(a.name)) - int64(copyIndexKey(b.name)))
	})
	write := func(v any) error {
		data, err := jsonBytes(v, "")
		if err == nil {
			output.Write(bytes.TrimSuffix(data, []byte{'\n'}))
		}
		return err
	}
	output.WriteByte('{')
	for i, p := range ordered {
		if i > 0 {
			output.WriteByte(',')
		}
		if err := write(p.name); err != nil {
			return nil, err
		}
		output.WriteByte(':')
		if err := write(p.value); err != nil {
			return nil, err
		}
	}
	output.WriteByte('}')
	return output.Bytes(), nil
}

func copyDecodeJSON(d *json.Decoder) (any, error) {
	v, err := d.Token()
	if err != nil {
		return nil, err
	}
	switch v {
	case json.Delim('{'):
		o := &copyObject{}
		for d.More() {
			k, err := d.Token()
			if err != nil {
				return nil, err
			}
			value, err := copyDecodeJSON(d)
			if err != nil {
				return nil, err
			}
			o.set(k.(string), value)
		}
		_, err := d.Token()
		return o, err
	case json.Delim('['):
		items := []any{}
		for d.More() {
			item, err := copyDecodeJSON(d)
			if err != nil {
				return nil, err
			}
			items = append(items, item)
		}
		_, err := d.Token()
		return items, err
	default:
		if number, ok := v.(json.Number); ok {
			n, _ := number.Float64()
			if math.IsInf(n, 0) {
				return nil, nil
			}
			if n == 0 {
				return float64(0), nil
			}
			return n, nil
		}
		return v, nil
	}
}

type copyGitData struct {
	Runtime   string  `json:"runtime"`
	HooksPath string  `json:"hooksPath"`
	Was       *string `json:"was"`
	Chain     *string `json:"chain"`
	Changed   bool    `json:"changed"`
	DryRun    bool    `json:"dryRun"`
}

func copyNullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func copyGitHooks(kitchen string, dry bool, journal *adoptionJournal) (envelope, error) {
	sources := []source{copySource(kitchen)}
	dir := copyGitHooksDir(kitchen)
	if dir == "" {
		return copyOneError("hooks", 2, sources, "no-git-hooks", kitchen+" has no kitchen/git-hooks/", copyMissingSync(kitchen)), nil
	}
	top, err := copyGit(kitchen, "rev-parse", "--show-toplevel")
	actual, topErr := filepath.EvalSymlinks(copyTrim(top))
	want, kitchenErr := filepath.EvalSymlinks(kitchen)
	if err != nil || topErr != nil || kitchenErr != nil || actual != want {
		return copyOneError("hooks", 2, sources, "not-a-repo", kitchen+" is not the top of a git repo", "git -C "+shellQuote(kitchen)+" rev-parse --show-toplevel"), nil
	}
	was, chain, changed := copyGitHooksChain(kitchen, dir)
	if changed && !dry {
		if err := copyGitHooksJournal(journal, dir, was); err != nil {
			return envelope{}, err
		}
		if was != "" {
			if _, err := copyGit(kitchen, "config", "jstack.hooks.chain", was); err != nil {
				return envelope{}, err
			}
		}
		if _, err := copyGit(kitchen, "config", "core.hooksPath", dir); err != nil {
			return envelope{}, err
		}
	}
	return respond("hooks", 0, copyGitData{"git", dir, copyNullable(was), copyNullable(chain), changed, dry}, nil, sources), nil
}

// The gate folder a kitchen ships, kitchen/git-hooks, or jstack/git-hooks in jstack's own repo; "" when it has none.
func copyGitHooksDir(kitchen string) string {
	for _, candidate := range []string{"kitchen/git-hooks", "jstack/git-hooks"} {
		if copyIsFile(filepath.Join(kitchen, candidate, "pre-commit")) {
			return candidate
		}
	}
	return ""
}

// The hooks path dir replaces, and the chain that keeps the replaced hooks running after jstack's.
func copyGitHooksChain(kitchen, dir string) (was, chain string, changed bool) {
	was, _ = copyGit(kitchen, "config", "--get", "core.hooksPath")
	was = copyTrim(was)
	chain = was
	changed = was != dir
	if was == "" || !changed {
		chain, _ = copyGit(kitchen, "config", "--get", "jstack.hooks.chain")
		chain = copyTrim(chain)
	}
	return was, chain, changed
}

// Records in the adoption journal what wiring dir over was changes, so jstack init --remove can put it back.
func copyGitHooksJournal(journal *adoptionJournal, dir, was string) error {
	if journal == nil {
		return nil
	}
	config := map[string]adoptionStamp{"core.hooksPath": {Kind: "config", Value: dir}}
	if was != "" {
		config["jstack.hooks.chain"] = adoptionStamp{Kind: "config", Value: was}
	}
	return journal.record(nil, config)
}
