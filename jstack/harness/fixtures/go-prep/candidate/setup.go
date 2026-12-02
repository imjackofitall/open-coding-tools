package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type run struct {
	o                                     options
	ctx                                   context.Context
	present                               presenter
	oct, cwd, repo, route, j, version, id string
	mac, wantLogin                        bool
	facts                                 facts
	states                                map[string]stepState
	card                                  fields
	manifest, resume                      *manifest
	table                                 []meta
	n                                     int
	began, t0                             time.Time
	ran                                   []fields
	logDir                                string
	held                                  map[string][]byte
}

func (r *run) event(kind string, e fields) {
	e["type"], e["at"] = kind, time.Since(r.began).Milliseconds()
	if r.n != 0 {
		if _, ok := e["n"]; !ok && kind != "end" {
			e["n"] = r.n
		}
	}
	r.present.emit(e)
}

func (r *run) begin(table []meta) {
	r.table = table
	steps := make([]fields, 0, len(table))
	for i, s := range table {
		steps = append(steps, fields{"n": i + 1, "name": s.name, "title": s.title})
	}
	r.event("begin", fields{"route": nullable(r.route), "oct": nullable(r.oct), "dryRun": r.o.dry, "steps": steps})
}
func (r *run) step(n int, dry ...bool) {
	r.n, r.t0, r.ran = n, time.Now(), []fields{}
	s := r.table[n-1]
	e := fields{"name": s.name, "title": s.title}
	if len(dry) > 0 {
		e["dry"] = dry[0]
	}
	r.event("step", e)
}
func (r *run) logFile() string { return fmt.Sprintf("%d-%s.log", r.n, r.table[r.n-1].name) }
func (r *run) record(state, summary string) {
	if r.manifest != nil {
		r.manifest.step(fields{"n": r.n, "name": r.table[r.n-1].name, "state": state, "summary": summary, "ms": time.Since(r.t0).Milliseconds(), "commands": r.ran})
	}
}
func (r *run) done(summary string) {
	r.event("done", fields{"ms": time.Since(r.t0).Milliseconds(), "summary": summary})
	r.record("done", summary)
}
func (r *run) skip(n int, why string) {
	r.step(n)
	r.event("skipped", fields{"why": why})
	r.record("skipped", why)
}
func (r *run) note(s string, level ...string) {
	l := "info"
	if len(level) > 0 {
		l = level[0]
	}
	r.event("note", fields{"text": s, "level": l})
}
func (r *run) end(exit int, summary string) int {
	var file any
	if r.manifest != nil {
		r.manifest.set(fields{"exit": exit, "finishedAt": iso()})
		file = r.manifest.file
	}
	r.event("end", fields{"exit": exit, "summary": summary, "run": file})
	return exit
}
func (r *run) ask(n int, id, prompt string, def any, more fields) any {
	v := def
	if !r.o.yes {
		if more == nil {
			more = fields{}
		}
		more["n"], more["id"], more["text"], more["default"] = n, id, prompt, def
		r.event("ask", more)
		type reply struct {
			value any
			err   error
		}
		done := make(chan reply, 1)
		go func() {
			var value any
			err := r.present.answer(&value)
			done <- reply{value, err}
		}()
		select {
		case <-r.ctx.Done():
			panic(stopped{"prep"})
		case answer := <-done:
			check(answer.err)
			v = answer.value
		}
	}
	r.event("answer", fields{"n": n, "id": id, "value": v, "auto": r.o.yes})
	return v
}
func (r *run) confirm(n int, id, prompt string, def bool) bool {
	return r.ask(n, id, prompt, def, fields{"choices": []fields{{"value": true, "label": "yes"}, {"value": false, "label": "no"}}}) == true
}

func (r *run) failure(e any) int {
	switch f := e.(type) {
	case stopped:
		t := time.Now().Format("15:04")
		r.event("stopped", fields{"cmd": f.cmd, "time": t})
		r.record("stopped", "stopped by you at "+t)
		return r.end(1, fmt.Sprintf("step %d stopped by you at %s", r.n, t))
	case failed:
		if r.logDir != "" {
			f.data["log"] = filepath.Join(r.logDir, r.logFile())
		}
		message := as[string](f.data["message"])
		r.event("failed", f.data)
		r.record("failed", message)
		if r.repo != "" && !r.o.dry {
			if argv := knownFix(f.data, r.repo); len(argv) != 0 && r.confirm(r.n, "fix", "Run the fix, "+text(f.data["fix"], "")+"?", false) {
				x := r.logged(r.logFile(), invocation{args: argv})
				if r.ctx.Err() != nil {
					r.note("the fix was stopped by you", "warn")
				} else if x.exit == 0 {
					r.note("the fix ran. Run prep again to carry on")
				} else {
					r.note(fmt.Sprintf("the fix exited %v", x.status()), "warn")
				}
			}
		}
		return r.end(f.exit, fmt.Sprintf("step %d failed: %s", r.n, message))
	default:
		panic(e)
	}
}

func (r *run) setup() (code int) {
	defer func() {
		if e := recover(); e != nil {
			code = r.failure(e)
		}
	}()
	r.id = stamp()
	cwdTop := top(r.cwd)
	early := ""
	if r.o.repo != "" {
		early = top(abs(r.cwd, r.o.repo))
	} else if cwdTop != r.oct {
		early = cwdTop
	}
	if early != "" {
		r.route = "kitchen"
		if early == r.oct {
			r.route = "workshop"
		}
	}
	table := kitchenSteps
	if r.route == "workshop" {
		table = workshopSteps
	}
	r.begin(table)
	r.step(1)
	by := r.checkTools(func(t tool) bool { return !t.legacy && (!t.mac || r.mac) })
	if !r.mac {
		r.note(strings.TrimSpace(by["uname"].out)+": the display steps are macOS only", "warn")
	}
	r.done("all found")
	r.step(2)
	head := r.sh("git", "-C", r.oct, "rev-parse", "--short", "HEAD")
	var dirty []string
	noLibrary := false
	guard := func() {
		if len(dirty) != 0 {
			panic(failed{3, fields{"exit": 3, "cmd": "git -C " + r.oct + " status --porcelain", "code": "jstack-uncommitted", "message": "the checkout has uncommitted changes in jstack's shared parts, which sync would refuse: " + strings.Join(dirty, ", "), "fix": "git -C " + r.oct + " status --short"}})
		}
		if noLibrary {
			panic(failed{2, fields{"exit": 2, "cmd": quote(firstCard(filepath.Join(r.oct, "jstack"))...), "code": "checkout-not-installed", "message": "the checkout's card library can't load: its packages aren't installed, and step 6 needs them", "fix": quote("cd", r.oct) + " && " + quote(install...)}})
		}
	}
	if head.exit != 0 {
		r.note("the checkout isn't a git repo, so there is nothing to check")
		r.done("not a git checkout")
	} else {
		args := []string{"git", "-C", r.oct, "status", "--porcelain", "--untracked-files=all", "--"}
		for _, p := range shared {
			args = append(args, "jstack/"+p)
		}
		status := r.sh(args...)
		for _, line := range strings.Split(status.out, "\n") {
			if len(line) > 3 {
				dirty = append(dirty, line[3:])
			}
		}
		remote := r.sh("git", "-C", r.oct, "branch", "-r", "--contains", "HEAD")
		on := ""
		for _, line := range strings.Split(remote.out, "\n") {
			if s := strings.TrimSpace(line); s != "" && !strings.Contains(s, "->") {
				on = s
				break
			}
		}
		sha := strings.TrimSpace(head.out)
		if on == "" {
			r.note("not pushed: "+sha+" isn't on any remote branch, as of your last fetch", "warn")
		}
		if r.route != "workshop" && len(dirty) == 0 {
			noLibrary = !installed(r.oct)
		}
		if r.route == "kitchen" {
			guard()
		}
		suffix := "not pushed"
		if on != "" {
			suffix = "on " + on
		}
		r.done(sha + " " + suffix)
	}
	r.step(3)
	target := early
	if r.o.repo != "" {
		target = abs(r.cwd, r.o.repo)
	}
	if target == "" {
		if r.o.yes {
			refusal(2, "prep", "no kitchen: run prep from the kitchen's root, or name it", filepath.Join(r.oct, "prep/prep")+" --repo <path>")
		}
		choices := []fields{}
		if cwdTop == r.oct {
			choices = append(choices, fields{"value": r.oct, "label": r.oct + ": the checkout itself (the workshop route)"})
		}
		parent := filepath.Dir(r.oct)
		entries, _ := os.ReadDir(parent)
		for _, e := range entries {
			sibling := filepath.Join(parent, e.Name())
			if sibling == r.oct || !has(filepath.Join(sibling, ".git")) {
				continue
			}
			state := "not set up"
			if v := lockOf(sibling)["version"]; v != nil {
				state = "set up · " + text(v, "")
			}
			choices = append(choices, fields{"value": sibling, "label": sibling + "  " + state})
		}
		var def any
		if len(choices) > 0 {
			def = choices[0]["value"]
		}
		target = text(r.ask(3, "repo", "Which repo is the kitchen? Pick one, or type a path", def, fields{"choices": choices, "free": true}), ".")
	}
	dir := abs(r.cwd, target)
	x := r.sh("git", "-C", dir, "rev-parse", "--show-toplevel")
	if x.exit != 0 {
		panic(failed{2, fields{"exit": x.status(), "cmd": x.cmd, "message": target + " is not a git repo, and undo leans on git", "fix": "git -C " + target + " init"}})
	}
	var err error
	r.repo, err = filepath.EvalSymlinks(strings.TrimSpace(x.out))
	check(err)
	if r.repo == r.oct {
		r.route, r.table = "workshop", workshopSteps
		r.done(r.repo + ", the checkout itself: the workshop route")
		return r.workshop()
	}
	r.route = "kitchen"
	guard()
	r.checkTools(func(t tool) bool { return t.legacy && (!t.mac || r.mac) })
	r.j, err = filepath.Rel(r.repo, filepath.Join(r.oct, "jstack"))
	check(err)
	r.facts = probe(r.repo, r.j, r.mac)
	f := r.facts
	r.states = f.states(r.mac)
	if !f.hasConfig {
		chef := git(r.repo, "config", "user.name")
		if chef == "" {
			chef = "the chef"
		}
		r.card = fields{}
		r.card["name"] = r.ask(8, "name", "Kitchen name (it also names the LaunchAgent and the Keychain account)", filepath.Base(r.repo), nil)
		r.card["chef"] = r.ask(8, "chef", "Chef", chef, nil)
		port := r.ask(8, "port", "Port on 127.0.0.1", freePort(), nil)
		if v, ok := port.(string); ok {
			n, err := strconv.ParseFloat(v, 64)
			if err == nil {
				port = n
			} else {
				port = "NaN"
			}
		}
		r.card["port"] = port
		r.card["modules"] = r.ask(8, "modules", "Modules (the others, such as cooks, need an adapter first: see dashboard/modules/<id>/README.md)", modules, nil)
	} else {
		r.card = fields{"name": f.kitchen, "chef": f.card["chef"], "port": f.card["port"], "modules": f.card["modules"]}
	}
	if r.mac {
		file := plist(text(r.card["name"], ""))
		on := has(file)
		r.wantLogin = r.confirm(11, "login", "Start the display at login? It writes "+file+", the one file outside the repo, and needs no sudo", on)
		s := stepState{"todo", ""}
		if r.wantLogin == on {
			if on {
				s = stepState{"done", "already on"}
			} else {
				s = stepState{"skip", "you said no"}
			}
		} else if on {
			s.state = "update"
		}
		r.states["login"] = s
	}
	r.version = text(obj(f.sync["data"])["version"], text(f.lock["version"], ""))
	for _, p := range writes {
		if !contains(f.plate, p) {
			r.note("this repo's git ignores "+p+", so step 12 leaves it out of the commit and it stays on this machine", "warn")
		}
	}
	work := false
	for _, s := range r.states {
		if s.state == "todo" || s.state == "update" {
			work = true
			break
		}
	}
	if work {
		open := openRun(r.repo)
		var theirs []string
		for _, p := range f.dirty {
			if open != nil {
				file := obj(obj(open.data["files"])[p])
				if file["sha"] != nil && file["sha"] == digest(filepath.Join(r.repo, p)) {
					r.resume = open
					continue
				}
			}
			theirs = append(theirs, p)
		}
		if len(theirs) != 0 {
			refusal(3, "git status --porcelain -- "+strings.Join(writes, " "), "uncommitted changes where prep writes: "+strings.Join(theirs, ", ")+". Undo couldn't tell your edit from its own, so commit or stash them first", "git status --short -- "+strings.Join(theirs, " "))
		}
	}
	clean := "clean where prep writes"
	if r.resume != nil {
		r.note("carrying on run " + r.resume.id + ": its files are as it left them, and prep undo takes both back")
		clean = "nothing of yours uncommitted where prep writes"
	}
	if !work {
		clean = "already plated"
	}
	r.done(r.repo + ", " + clean)
	r.kitchenSheet()
	if !work {
		r.note("already plated with jstack " + text(nullable(r.version), "null"))
		if len(f.dirty) != 0 {
			r.note("not committed yet: "+quote(stepAdd(f.plate)...)+" && git commit", "warn")
		}
		return r.end(0, "already plated: nothing to do")
	}
	if r.o.dry {
		return r.dryKitchen()
	}
	return r.kitchen()
}

func installed(oct string) bool {
	if _, err := exec.LookPath("node"); err != nil {
		return true // Step 3 reports the missing runtime.
	}
	const resolve = `require("node:module").createRequire(process.argv[1]).resolve("yaml")`
	return capture(oct, "node", "-e", resolve, filepath.Join(oct, "jstack/dashboard/core/cards/card.ts")).exit == 0
}

func contains[T comparable](list []T, x T) bool {
	for _, v := range list {
		if x == v {
			return true
		}
	}
	return false
}

func (r *run) sheet(states map[string]stepState, cmds map[int][]string, card fields) {
	steps := make([]fields, 0, len(r.table))
	for i, s := range r.table {
		n := i + 1
		state := states[s.name]
		if n < 4 {
			state.state = "done"
		}
		commands := cmds[n]
		if commands == nil {
			commands = []string{}
		}
		steps = append(steps, fields{"n": n, "name": s.name, "title": s.title, "state": state.state, "why": nullable(state.why), "writes": s.writes, "cmds": commands, "network": s.network})
	}
	r.event("sheet", fields{"route": r.route, "repo": r.repo, "version": nullable(r.version), "kitchen": card["name"], "chef": card["chef"], "port": card["port"], "steps": steps})
}

func (r *run) workshop() int {
	docsCheck := "cd docs && " + quote(docs...)
	wantDocs := r.confirm(5, "docs", "Run the docs check too ("+docsCheck+")?", false)
	wantTests := r.confirm(6, "tests", "Run jstack's tests too (jstack/test.sh)?", false)
	states := map[string]stepState{"install": {"todo", ""}, "docs": {"skip", "you said no"}, "tests": {"skip", "you said no"}}
	if wantDocs {
		states["docs"] = stepState{"todo", ""}
	}
	if wantTests {
		states["tests"] = stepState{"todo", ""}
	}
	cmds := map[int][]string{4: previews(install), 5: {docsCheck}, 6: previews(tests)}
	r.sheet(states, cmds, nil)
	if r.o.dry {
		for n := 4; n <= 6; n++ {
			if states[r.table[n-1].name].state == "skip" {
				r.skip(n, "you said no")
				continue
			}
			r.step(n, true)
			r.note("would run " + cmds[n][0] + ". This one can't be previewed.")
			r.done("not run: dry run")
		}
		return r.end(0, "dry run: nothing written")
	}
	if pin := capture(r.oct, "bun", "--version"); pin.exit != 0 || strings.TrimSpace(pin.out) != "1.4.5" {
		found := text(nullable(strings.TrimSpace(pin.out)), "none")
		refusal(2, pin.cmd, "prep needs Bun 1.4.5 for the frozen install (found "+found+")", "https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5")
	}
	if wantDocs || wantTests {
		r.checkTools(func(t tool) bool { return t.name == "node" || (wantDocs && t.name == "npm") })
	}
	r.manifest = newManifest(r.repo, r.id, fields{"route": r.route, "oct": r.oct}, []string{"node_modules"}, nil)
	r.openLog(r.id)
	r.step(4)
	must(r.sh(install...))
	r.done("installed")
	if wantDocs {
		r.step(5)
		must(r.invoke(invocation{args: docs, cwd: filepath.Join(r.oct, "docs"), show: docsCheck}))
		r.done("the docs check passed")
	} else {
		r.skip(5, "you said no")
	}
	if wantTests {
		r.step(6)
		must(r.sh(tests...))
		r.done("jstack's tests passed")
	} else {
		r.skip(6, "you said no")
	}
	return r.end(0, "the workshop is set up")
}
