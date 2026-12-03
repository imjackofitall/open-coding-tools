package main

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type tool struct {
	name, version, need, brew, url string
	min                            int
	mac, legacy                    bool
}

var tools = []tool{
	{"git", "--version", "everything", "git", "https://git-scm.com/downloads", 0, false, false},
	{"jq", "--version", "the gates", "jq", "https://jqlang.org/download/", 0, false, false},
	{"bash", "--version", "the gates", "bash", "https://www.gnu.org/software/bash/", 0, false, false},
	{"uname", "-s", "", "", "", 0, false, false},
	{"sw_vers", "-productVersion", "", "", "", 0, true, false},
	{"id", "-u", "", "", "", 0, false, false},
	{"node", "--version", "the dashboard, git gates and optional workshop checks", "node", "https://nodejs.org/en/download", 24, false, true},
	{"npm", "--version", "the dashboard build", "node", "https://nodejs.org/en/download", 0, true, true},
}
var versionRE = regexp.MustCompile(`\d+(?:\.\d+)+`)

func (r *run) checkTools(want func(tool) bool) map[string]result {
	results := map[string]result{}
	type missing struct{ message, fix, cmd string }
	var absent []missing
	for _, t := range tools {
		if !want(t) {
			continue
		}
		x := r.invoke(invocation{args: []string{t.name, t.version}, cwd: r.cwd})
		results[t.name] = x
		if t.need == "" {
			continue
		}
		message := ""
		if x.exit != 0 {
			message = fmt.Sprintf("%s missing (for %s)", t.name, t.need)
		} else if t.min != 0 {
			v := versionRE.FindString(x.out)
			major, _, _ := strings.Cut(v, ".")
			n, err := strconv.Atoi(major)
			if err == nil && n < t.min {
				message = fmt.Sprintf("%s too old: %s, needs %d", t.name, v, t.min)
			}
		}
		if message == "" {
			continue
		}
		fix := t.url
		if _, err := exec.LookPath("brew"); t.brew != "" && err == nil {
			fix = "brew install " + t.brew
		}
		absent = append(absent, missing{message, fix, t.name})
	}
	if strings.TrimSpace(results["id"].out) == "0" {
		panic(failed{3, fields{"exit": 0, "cmd": "id -u", "message": "prep never runs as root. Run it as yourself."}})
	}
	if len(absent) != 0 {
		for _, m := range absent[1:] {
			r.note(m.message+": "+m.fix, "warn")
		}
		m := absent[0]
		panic(failed{2, fields{"exit": 127, "cmd": m.cmd, "message": m.message, "fix": m.fix}})
	}
	return results
}

func top(dir string) string {
	x := capture(dir, "git", "rev-parse", "--show-toplevel")
	if x.exit != 0 {
		return ""
	}
	p, err := filepath.EvalSymlinks(strings.TrimSpace(x.out))
	check(err)
	return p
}
func git(repo string, args ...string) string {
	return strings.TrimSpace(capture(repo, append([]string{"git"}, args...)...).out)
}
func lockOf(repo string) fields {
	return decode(as[string](read(filepath.Join(repo, "kitchen/jstack.lock"))))
}

func freePort() int {
	for port := 3333; port < 3433; port++ {
		c, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", port), 200*time.Millisecond)
		if err != nil {
			return port
		}
		c.Close()
	}
	return 3333
}

func porcelain(repo string, paths ...string) ([]string, map[string]string) {
	x := capture(repo, append([]string{"git", "status", "--porcelain", "-z", "--untracked-files=all", "--"}, paths...)...)
	data := map[string]string{}
	var names []string
	s := x.out
	for s != "" {
		line, next, _ := strings.Cut(s, "\x00")
		s = next
		if len(line) < 4 {
			continue
		}
		p := line[3:]
		data[p] = line[:2]
		names = append(names, p)
		if line[0] == 'R' || line[0] == 'C' {
			_, s, _ = strings.Cut(s, "\x00")
		}
	}
	return names, data
}

func hasCards(repo string) bool {
	areas, _ := os.ReadDir(filepath.Join(repo, ".plans"))
	for _, area := range areas {
		if !area.IsDir() {
			continue
		}
		files, _ := os.ReadDir(filepath.Join(repo, ".plans", area.Name(), "cards"))
		for _, f := range files {
			if strings.HasSuffix(f.Name(), ".md") {
				return true
			}
		}
	}
	return false
}

type facts struct {
	lock, sync, hooks, card                                                                              fields
	hasConfig, hasDash, hasTeam, hasCards, ignoredScratch, ignoredLocks, built, running, keychain, login bool
	hooksPath, kitchen                                                                                   string
	dirty                                                                                                []string
	plate                                                                                                []string
}

type stepState struct{ state, why string }

func (f facts) ignored() bool { return f.ignoredScratch && f.ignoredLocks }
func (f facts) states(mac bool) map[string]stepState {
	s := map[string]stepState{}
	todo, done := stepState{"todo", ""}, stepState{"done", "already done"}
	synced := f.lock != nil && noChange(f.sync)
	s["sync"] = todo
	if synced {
		s["sync"] = done
	} else if f.lock != nil {
		if f.sync["ok"] == true {
			s["sync"] = stepState{"update", "jstack " + text(obj(f.sync["data"])["version"], "?") + " has changes"}
		} else {
			why := "sync --dry-run gave no envelope"
			if a := as[[]any](f.sync["errors"]); len(a) > 0 {
				why = text(obj(a[0])["message"], why)
			}
			s["sync"] = stepState{"todo", why}
		}
	}
	for _, k := range []string{"team", "board", "gates", "card", "build", "key"} {
		s[k] = todo
	}
	if f.hasTeam {
		s["team"] = stepState{"done", "kitchen.config is there, and it's yours"}
	}
	if f.hasCards {
		s["board"] = stepState{"done", "the board has cards"}
	}
	if synced && noChange(f.hooks) && f.hooksPath == "kitchen/git-hooks" {
		s["gates"] = done
	}
	if f.hasConfig && f.ignored() {
		s["card"] = done
	}
	if !mac {
		for _, k := range []string{"build", "key", "login"} {
			s[k] = stepState{"skip", "macOS only"}
		}
		return s
	}
	if f.built {
		why := ""
		if !f.keychain {
			why = "no owner key yet"
		}
		s["build"] = stepState{"update", why}
		if synced && f.keychain {
			s["build"] = done
		}
	}
	if f.running {
		s["key"] = stepState{"update", ""}
		if s["build"].state == "done" {
			s["key"] = done
		}
	}
	return s
}

func noChange(e fields) bool {
	d := obj(e["data"])
	if e["ok"] != true || d == nil {
		return false
	}
	if v, ok := d["changed"].(bool); ok {
		return !v
	}
	for _, k := range []string{"added", "changed", "removed"} {
		switch v := d[k].(type) {
		case nil:
		case []any:
			if len(v) != 0 {
				return false
			}
		case bool:
			if v {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func probe(repo, j string, mac bool) facts {
	has := func(p string) bool { return has(filepath.Join(repo, p)) }
	f := facts{lock: lockOf(repo), hasConfig: has("dashboard/dash.config.ts"), hasDash: has(dash), hasTeam: has("kitchen.config"), hasCards: hasCards(repo), built: has("dashboard/.next/BUILD_ID")}
	var cfg fields
	ignored := make([]bool, len(writes))
	var wg sync.WaitGroup
	wg.Go(func() { f.sync = envelope(capture(repo, syncArgs(j, true)...).out) })
	if has("kitchen/cli/jstack.ts") {
		wg.Go(func() { f.hooks = envelope(capture(repo, hooksArgs("claude-code", true)...).out) })
	}
	if f.hasConfig && f.hasDash {
		wg.Go(func() { cfg = envelope(capture(repo, showDash("config", "--json")...).out) })
	}
	wg.Go(func() { f.ignoredScratch = capture(repo, ignoreScratch...).exit == 0 })
	wg.Go(func() { f.ignoredLocks = capture(repo, ignoreLocks...).exit == 0 })
	wg.Go(func() { f.hooksPath = git(repo, "config", "--get", "core.hooksPath") })
	wg.Go(func() { f.dirty, _ = porcelain(repo, writes...) })
	for i, p := range writes {
		wg.Go(func() { ignored[i] = capture(repo, "git", "check-ignore", "-q", "--", p).exit == 0 })
	}
	if mac && f.hasConfig && f.hasDash && f.built {
		wg.Go(func() { f.running = capture(repo, showDash("status")...).exit == 0 })
	}
	wg.Wait()
	if cfg["ok"] == true {
		f.card = obj(cfg["data"])
	}
	f.kitchen = text(f.card["kitchen"], filepath.Base(repo))
	if mac {
		f.keychain = capture(repo, keychain("find", f.kitchen)...).exit == 0
		f.login = hasAbs(plist(f.kitchen))
	}
	for i, p := range writes {
		if !ignored[i] {
			f.plate = append(f.plate, p)
		}
	}
	return f
}

func hasAbs(p string) bool { return has(p) }
