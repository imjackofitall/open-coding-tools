package main

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

func (r *run) has(p string) bool { return has(filepath.Join(r.repo, p)) }
func (r *run) loginCommand() []string {
	if r.wantLogin {
		return showDash("service", "install")
	}
	return showDash("service", "remove")
}
func (r *run) kitchenSheet() {
	f := r.facts
	_, gate := smoke(r.repo)
	cmds := map[int][]string{
		4: previews(syncArgs(r.j, false), checkCopies()), 5: previews(teamWrite(), learn()),
		6: previews(firstCard(r.j)), 7: {quote(hooksArgs("claude-code", false)...), gate, quote(hooksArgs("git", false)...)},
		9: previews(showDash("install")), 10: previews(showDash("start"), showDash("status")),
		11: previews(r.loginCommand()), 12: previews(stepAdd(f.plate), plateCommit(r.version)),
	}
	if !r.has("kitchen/invariants-baseline.json") {
		cmds[4] = append(cmds[4], quote(seedBaseline()...))
	}
	if !r.has(areaReadme) {
		cmds[6] = append(previews(areaWrite(), stepAdd([]string{areaReadme}), areaCommit()), cmds[6]...)
	}
	if !f.hasConfig {
		cmds[8] = previews(cardInit(r.card))
	}
	if !f.ignored() {
		in, _ := ignoreLine(false, !f.ignoredScratch, !f.ignoredLocks)
		cmds[8] = append(cmds[8], in.show)
	}
	if f.running {
		cmds[10] = append(previews(showDash("stop")), cmds[10]...)
	}
	r.states["plate"] = stepState{"todo", "on a key, at the end"}
	// The sheet leaves the ordinary already-done reason implicit for sync.
	states := make(map[string]stepState, len(r.states))
	for k, s := range r.states {
		states[k] = s
	}
	if states["sync"].state == "done" {
		states["sync"] = stepState{"done", ""}
	}
	r.sheet(states, cmds, r.card)
}

func (r *run) dryKitchen() int {
	f := r.facts
	r.step(4, true)
	r.done(preview(r.sh(syncArgs(r.j, true)...)))
	later := func(n int, argv ...[]string) {
		s := r.states[r.table[n-1].name]
		if s.state == "done" || s.state == "skip" || s.state == "" {
			why := s.why
			if why == "" {
				why = "already done"
			}
			r.skip(n, why)
			return
		}
		r.step(n, true)
		r.note("would run " + strings.Join(previews(argv...), ", then ") + ". This one can't be previewed.")
		r.done("not run: dry run")
	}
	later(5, teamWrite(), learn())
	if !r.has(areaReadme) {
		later(6, areaWrite(), stepAdd([]string{areaReadme}), areaCommit(), firstCard(r.j))
	} else {
		later(6, firstCard(r.j))
	}
	r.step(7, true)
	if r.has("kitchen/hooks") {
		claude := preview(r.sh(hooksArgs("claude-code", true)...))
		g := "not previewed: no kitchen/git-hooks/ yet"
		if r.has("kitchen/git-hooks") {
			g = preview(r.sh(hooksArgs("git", true)...))
		}
		r.done("claude-code " + claude + "; git " + g)
	} else {
		r.note("would run " + quote(hooksArgs("claude-code", false)...) + ", then " + quote(hooksArgs("git", false)...) + ". The gates arrive with sync, so they can't be previewed yet.")
		r.done("not previewed: no kitchen/hooks/ yet")
	}
	r.step(8, true)
	init := cardInit(r.card)
	if f.hasConfig {
		r.note("dashboard/dash.config.ts exists; dash init leaves it alone")
	} else if f.hasDash {
		r.sh(append(init, "--dry-run")...)
	} else {
		r.note("would run " + quote(init...) + ". dash init arrives with sync, so it can't be previewed yet.")
	}
	if !f.ignored() {
		in, lines := ignoreLine(false, !f.ignoredScratch, !f.ignoredLocks)
		r.note("would run " + in.show + ", adding to .gitignore: +" + strings.Join(lines, " +"))
	}
	r.done("previewed")
	later(9, showDash("install"))
	if f.running {
		later(10, showDash("stop"), showDash("start"), showDash("status"))
	} else {
		later(10, showDash("start"), showDash("status"))
	}
	later(11, r.loginCommand())
	r.step(12, true)
	r.note("would ask, then run " + quote(stepAdd(f.plate)...) + " and " + quote(plateCommit(r.version)...) + ". This one can't be previewed.")
	r.done("not run: dry run")
	return r.end(0, "dry run: nothing written")
}

func (r *run) kitchen() int {
	f, s := r.facts, r.states
	m := r.resume
	if m == nil {
		m = newManifest(r.repo, r.id, fields{"route": "kitchen", "oct": r.oct, "kitchen": r.card["name"], "version": nullable(r.version), "displayRunning": f.running, "plist": f.login, "keychain": f.keychain}, []string{"dashboard/node_modules", "dashboard/.next", "dashboard/next-env.d.ts", ".scratch/dash"}, watched)
	} else {
		m.watchFiles(watched)
		m.set(fields{"version": nullable(r.version), "exit": nil, "finishedAt": nil})
	}
	r.manifest = m
	r.openLog(r.id)
	if s["sync"].state == "done" {
		r.skip(4, "already done")
	} else {
		r.step(4)
		d := obj(envelope(must(r.sh(syncArgs(r.j, false)...)).out)["data"])
		r.version = text(d["version"], r.version)
		m.set(fields{"version": nullable(r.version)})
		must(r.sh(checkCopies()...))
		if !r.has("kitchen/invariants-baseline.json") {
			must(r.sh(seedBaseline()...))
		}
		r.done(changes(d))
	}
	if s["team"].state == "done" {
		r.skip(5, s["team"].why)
	} else {
		r.step(5)
		must(r.invoke(invocation{args: teamWrite(), input: fmt.Sprintf(team, r.card["name"])}))
		summary := "kitchen.config: [paths.shared] and [team]"
		if r.convention() {
			summary += " and [commit]"
		}
		r.done(summary)
	}
	if s["board"].state == "done" {
		r.skip(6, s["board"].why)
	} else {
		r.step(6)
		r.board()
	}
	if s["gates"].state == "done" {
		r.skip(7, "already done")
	} else {
		r.step(7)
		r.note("omp: not wired by prep yet: jstack has no omp bridge to point at")
		must(r.sh(hooksArgs("claude-code", false)...))
		payload, show := smoke(r.repo)
		x := r.invoke(invocation{args: []string{"bash", "kitchen/hooks/archive-not-delete.sh"}, input: payload, show: show, env: []string{"CLAUDE_PROJECT_DIR=" + r.repo}})
		if x.exit != 2 {
			panic(failed{1, fields{"exit": x.status(), "cmd": x.cmd, "message": "the gate let git clean through", "fix": "jq --version && bash --version"}})
		}
		m.set(fields{"hooksPathBefore": nullable(git(r.repo, "config", "--get", "core.hooksPath"))})
		g := obj(envelope(must(r.sh(hooksArgs("git", false)...)).out)["data"])
		summary := "claude-code and git wired"
		if g["changed"] == true {
			m.set(fields{"hooksPathSet": g["hooksPath"], "chainSet": g["was"] != nil})
			if g["was"] != nil {
				summary += ", chaining to " + text(g["was"], "")
			}
		}
		r.done(summary + "; the gate refused git clean")
	}
	name := text(r.card["name"], "")
	if s["card"].state == "done" {
		r.skip(8, "already done")
	} else {
		r.step(8)
		if !r.has("dashboard/dash.config.ts") {
			must(r.sh(cardInit(r.card)...))
			m.set(fields{"configWritten": true})
		} else {
			r.note("your file now: edit dashboard/dash.config.ts")
		}
		scratch, locks := r.sh(ignoreScratch...).exit != 0, r.sh(ignoreLocks...).exit != 0
		if scratch || locks {
			t := as[string](read(filepath.Join(r.repo, ".gitignore")))
			in, _ := ignoreLine(t != "" && !strings.HasSuffix(t, "\n"), scratch, locks)
			must(r.invoke(in))
			m.set(fields{"ignoreAdded": true})
		}
		r.done(fmt.Sprintf("%s, chef %s, port %s", name, text(r.card["chef"], "?"), text(r.card["port"], "?")))
	}
	port := text(r.card["port"], "undefined")
	if !r.mac {
		for n := 9; n <= 11; n++ {
			r.skip(n, "macOS only")
		}
	} else {
		if s["build"].state == "done" {
			r.skip(9, "already done")
		} else {
			r.step(9)
			common := git(r.repo, "rev-parse", "--path-format=absolute", "--git-common-dir")
			m.set(fields{"keychainExisted": capture(r.repo, keychain("find", name)...).exit == 0, "ownerPubExisted": has(filepath.Join(common, "jstack/owner.pub"))})
			x := must(r.invoke(invocation{args: showDash("install"), env: []string{"npm_config_progress=false"}}))
			if !r.has("dashboard/.next/BUILD_ID") {
				panic(failed{1, fields{"exit": 0, "cmd": x.cmd, "message": "dash install exited 0 but there is no dashboard/.next/BUILD_ID", "fix": quote(showDash("install")...)}})
			}
			writeState(r.repo, fields{"buildMs": x.ms})
			r.done(fmt.Sprintf("built in %d s; the owner key is in your login Keychain", (x.ms+500)/1000))
		}
		if s["key"].state == "done" {
			r.skip(10, "already done")
		} else {
			r.step(10)
			if f.running {
				must(r.sh(showDash("stop")...))
			}
			x := must(r.sh(showDash("start")...))
			m.set(fields{"displayStarted": true})
			must(r.sh(showDash("status")...))
			r.note("dashboard/bin/dash open hands the owner key to the page; macOS asks you first. Prep never sees it")
			url := displayURL.FindString(x.out)
			if url == "" {
				url = "http://127.0.0.1:" + port + "/"
			}
			r.done("the display answers on " + url)
		}
		if z := s["login"]; z.state == "done" || z.state == "skip" {
			r.skip(11, z.why)
		} else {
			r.step(11)
			m.set(fields{"loginExisted": has(plist(name))})
			must(r.sh(r.loginCommand()...))
			if r.wantLogin {
				m.set(fields{"serviceInstalled": true})
				r.done("on: " + plist(name))
			} else {
				m.set(fields{"serviceRemoved": true})
				r.done("off")
			}
		}
	}
	r.step(12)
	var plate []string
	for _, p := range f.plate {
		if r.has(p) {
			plate = append(plate, p)
		}
	}
	left := false
	if len(plate) == 0 || strings.TrimSpace(r.sh(append([]string{"git", "status", "--short", "--"}, plate...)...).out) == "" {
		r.done("nothing to commit")
	} else {
		if !r.confirm(12, "commit", "Commit "+strings.Join(plate, ", ")+" now?", true) {
			left = true
			r.event("skipped", fields{"why": "you said no"})
			r.note("to commit it yourself: " + quote(stepAdd(plate)...) + " && " + quote(plateCommit(r.version)...))
			r.record("skipped", "you said no")
		} else {
			must(r.sh(stepAdd(plate)...))
			must(r.sh(plateCommit(r.version)...))
			head := git(r.repo, "rev-parse", "HEAD")
			m.set(fields{"commit": head})
			r.done("committed " + short(head))
		}
	}
	writeState(r.repo, fields{"version": nullable(r.version)})
	summary := "plated: jstack "
	if left {
		summary = "set up, not committed: jstack "
	}
	return r.end(0, summary+text(nullable(r.version), "null")+" in "+r.repo)
}

var displayURL = regexp.MustCompile(`https?://\S+`)

func (r *run) convention() bool {
	e := envelope(r.sh(learn()...).out)
	d := obj(e["data"])
	if e["ok"] != true {
		message := "commit learn did not run"
		if a := as[[]any](e["errors"]); len(a) > 0 {
			message = text(obj(a[0])["message"], message)
		}
		r.note("no [commit] to propose: "+message, "warn")
		return false
	}
	const rel = ".scratch/prep/commit.toml"
	toml := as[string](d["toml"])
	write(filepath.Join(r.repo, rel), toml)
	count := text(d["commits"], "0")
	word := count + " commits"
	if count == "1" {
		word = "commit"
	}
	if !r.confirm(5, "convention", "Add the [commit] in "+rel+" to kitchen.config? Read from your last "+word+", it says how agents commit here", false) {
		r.note("to add it later, check " + rel + " and append it: cat " + rel + " >> kitchen.config")
		return false
	}
	must(r.invoke(invocation{args: []string{"sh", "-c", "cat >> kitchen.config"}, input: "\n" + toml}))
	return true
}

func (r *run) board() {
	m := r.manifest
	keyDir := git(r.repo, "rev-parse", "--path-format=absolute", "--git-common-dir")
	key := ""
	if keyDir != "" {
		key = filepath.Join(keyDir, "jstack/card.key")
	}
	prior := obj(m.data["board"])
	keyBefore, from := has(key), nullable(git(r.repo, "rev-parse", "-q", "--verify", "HEAD"))
	var files []string
	if prior != nil {
		keyBefore, from = as[bool](prior["keyBefore"]), prior["from"]
		for _, f := range as[[]any](prior["files"]) {
			files = append(files, as[string](obj(f)["path"]))
		}
	}
	defer func() {
		paths := make([]fields, 0, len(files))
		for _, p := range files {
			paths = append(paths, fields{"path": p, "sha": digest(filepath.Join(r.repo, p))})
		}
		var newKey any
		if !keyBefore && has(key) {
			newKey = key
		}
		m.set(fields{"board": fields{"from": from, "to": nullable(git(r.repo, "rev-parse", "-q", "--verify", "HEAD")), "files": paths, "key": newKey, "keyBefore": keyBefore}})
	}()
	if !r.has(areaReadme) {
		must(r.invoke(invocation{args: areaWrite(), input: areaText}))
		files = append(files, areaReadme)
		if r.sh(ignoreArea...).exit != 0 {
			must(r.sh(stepAdd([]string{areaReadme})...))
			must(r.sh(areaCommit()...))
		}
	}
	chef := text(r.card["chef"], "the chef")
	input := "title: " + cardTitle + "\narea: kitchen\nowner: " + jsonWord(chef) + "\n"
	d := obj(envelope(must(r.invoke(invocation{args: firstCard(r.j), input: input})).out)["data"])
	if p := as[string](d["path"]); p != "" {
		files = append(files, p)
	}
	r.done(fmt.Sprintf("%s %q, an idea for %s", text(d["id"], "undefined"), cardTitle, chef))
}
