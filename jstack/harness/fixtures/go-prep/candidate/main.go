package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
)

const usage = `usage: prep [--repo <path>] [--dry-run] [--plain] [--yes] [--json] [--offline]
            [--motion=show|live|calm] [--sound=off|events|all] [--intro=full|short|none] [--paper=day|night] [--tier=b|c|d|e]
       prep undo [<run>] [--repo <path>] [--dry-run] [--plain] [--yes] [--json]`

type fields map[string]any

type options struct {
	repo, cmd, run        string
	dry, plain, yes, json bool
	face                  fields
}

func parse(args []string) (options, error) {
	o := options{face: fields{}, cmd: "run"}
	var words []string
	choices := map[string][]string{"motion": {"show", "live", "calm"}, "sound": {"off", "events", "all"},
		"intro": {"full", "short", "none"}, "paper": {"day", "night"}, "tier": {"b", "c", "d", "e"}}
	for i := 0; i < len(args); i++ {
		a := args[i]
		key, value, equals := strings.Cut(a, "=")
		switch a {
		case "-h", "--help":
			o.cmd = "help"
			return o, nil
		case "--dry-run":
			o.dry = true
		case "--plain", "--screen-reader":
			o.plain = true
		case "--yes":
			o.yes = true
		case "--json":
			o.json = true
		case "--offline":
			o.face["offline"] = true
		default:
			name := strings.TrimPrefix(key, "--")
			switch {
			case key == "--repo":
				if !equals && i+1 < len(args) {
					i++
					value = args[i]
				}
				if value == "" {
					return o, fmt.Errorf("--repo needs a path")
				}
				o.repo = value
			case name != key && choices[name] != nil:
				if !slices.Contains(choices[name], value) {
					return o, fmt.Errorf("--%s takes %s", name, strings.Join(choices[name], ", "))
				}
				o.face[name] = value
			case strings.HasPrefix(a, "-"):
				return o, fmt.Errorf("unknown flag %s", a)
			default:
				words = append(words, a)
			}
		}
	}
	if len(words) == 0 {
		return o, nil
	}
	if words[0] != "undo" {
		return o, fmt.Errorf("unknown command %s", words[0])
	}
	if len(words) > 2 {
		return o, fmt.Errorf("undo takes one run, got %s", strings.Join(words[1:], " "))
	}
	o.cmd = "undo"
	if len(words) == 2 {
		o.run = words[1]
	}
	return o, nil
}

func entry(args []string, mac bool) (code int) {
	o, err := parse(args)
	if err != nil {
		fmt.Fprintf(os.Stderr, "prep: %s\n%s\n", err, usage)
		return 2
	}
	if o.cmd == "help" {
		fmt.Println(usage)
		return 0
	}
	tty := terminal(os.Stdin) && terminal(os.Stdout)
	if (!tty || o.json) && !o.yes {
		again := append([]string{"prep"}, args...)
		if !o.plain && !o.json {
			again = append(again, "--plain")
		}
		why := "not a terminal"
		if o.json {
			why = "--json needs --yes"
		}
		fmt.Fprintf(os.Stderr, "prep: %s: run %s, or run it in a terminal\n", why, quote(append(again, "--yes")...))
		return 2
	}
	defer func() {
		if e := recover(); e != nil {
			if err, ok := e.(ioFailure); ok {
				fmt.Fprintf(os.Stderr, "prep: %s\n", err.error)
				code = 2
			} else {
				panic(e)
			}
		}
	}()
	exe, err := os.Executable()
	check(err)
	exe, err = filepath.EvalSymlinks(exe)
	check(err)
	oct := filepath.Dir(filepath.Dir(filepath.Dir(exe)))
	cwd, err := os.Getwd()
	check(err)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	r := &run{o: o, oct: oct, cwd: cwd, mac: mac, ctx: ctx, began: time.Now(), held: map[string][]byte{}}
	// Preview children must not refresh Git's index or populate runtime caches.
	check(os.Setenv("BUN_RUNTIME_TRANSPILER_CACHE_PATH", "0"))
	if o.dry {
		check(os.Setenv("NODE_DISABLE_COMPILE_CACHE", "1"))
		check(os.Setenv("GIT_OPTIONAL_LOCKS", "0"))
	}
	if tty && !o.json {
		o.face["repo"], o.face["dryRun"], o.face["plain"], o.face["yes"] = nullable(o.repo), o.dry, o.plain, o.yes
		r.present = terminalFace(oct, o.face)
	} else if o.json {
		r.present = jsonFace()
	} else {
		r.present = plainFace(o.dry)
	}
	defer func() {
		if err := r.present.close(); err != nil && code == 0 {
			fmt.Fprintf(os.Stderr, "prep: %s\n", err)
			code = 2
		}
	}()
	if o.cmd == "undo" {
		return r.undo()
	}
	return r.setup()
}

var wordChars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_@%+=:,./-"

func quote(words ...string) string {
	var b strings.Builder
	for i, s := range words {
		if i != 0 {
			b.WriteByte(' ')
		}
		if s != "" && strings.Trim(s, wordChars) == "" {
			b.WriteString(s)
		} else {
			b.WriteString("'" + strings.ReplaceAll(s, "'", "'\\''") + "'")
		}
	}
	return b.String()
}

func terminal(f *os.File) bool {
	info, err := f.Stat()
	if err != nil || info.Mode()&os.ModeCharDevice == 0 {
		return false
	}
	// A character device such as /dev/null is not necessarily a terminal.
	c := exec.Command("/bin/stty", "-a")
	c.Stdin = f
	return c.Run() == nil
}

type ioFailure struct{ error }

func check(err error) {
	if err != nil {
		panic(ioFailure{err})
	}
}
func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}
func text(v any, fallback string) string {
	if v == nil {
		return fallback
	}
	return fmt.Sprint(v)
}
func as[T any](v any) T { x, _ := v.(T); return x }
func obj(v any) fields {
	if m, ok := v.(map[string]any); ok {
		return fields(m)
	}
	return as[fields](v)
}
func abs(dir, file string) string {
	if filepath.IsAbs(file) {
		return filepath.Clean(file)
	}
	return filepath.Join(dir, file)
}
func has(file string) bool     { _, err := os.Stat(file); return err == nil }
func mkdir(dir string)         { check(os.MkdirAll(dir, 0777)) }
func write(file, value string) { check(os.WriteFile(file, []byte(value), 0666)) }
func read(file string) any {
	b, err := os.ReadFile(file)
	if err != nil {
		return nil
	}
	return string(b)
}
func stamp() string { return time.Now().UTC().Format("2006-01-02T15-04-05") }
func iso() string   { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }
func pretty(value any) string {
	var b strings.Builder
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	e.SetIndent("", "  ")
	check(e.Encode(value))
	return b.String()
}
func decode(s string) fields {
	var f fields
	if json.Unmarshal([]byte(s), &f) != nil {
		return nil
	}
	return f
}
func jsonWord(v any) string {
	var b strings.Builder
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	check(e.Encode(v))
	return strings.TrimSuffix(b.String(), "\n")
}
