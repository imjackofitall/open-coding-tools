package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type undoKey struct{ path, what string }
type undoPlan struct {
	service, stop, keychain      bool
	hooks, board                 [][]string
	keys                         []undoKey
	remove, restore, kept, extra []string
	rewrite                      [][2]string
	ref, index                   []string
	log                          []string
	indexShow, input             string
}

func (r *run) undo() (code int) {
	defer func() {
		if e := recover(); e != nil {
			if _, ok := e.(stopped); ok {
				code = r.failure(e)
			} else {
				panic(e)
			}
		}
	}()
	r.repo = top(abs(r.cwd, r.o.repo))
	r.route = "undo"
	oct := r.oct
	r.oct = ""
	r.begin(undoSteps)
	r.oct = oct
	r.step(1)
	fail := func(exit int, message string, fix, log any) int {
		r.event("failed", fields{"exit": exit, "cmd": "prep undo", "message": message, "fix": fix, "log": log})
		return r.end(exit, message)
	}
	if r.repo == "" {
		return fail(2, "not in a git repo", "cd <kitchen> && prep undo", nil)
	}
	repo := r.repo
	names := listRuns(repo)
	name := r.o.run
	if name == "" && len(names) > 0 {
		name = names[len(names)-1]
	} else if name != "" && !strings.HasSuffix(name, ".json") {
		name += ".json"
	}
	if !contains(names, name) {
		message := "no run to undo"
		if r.o.run != "" {
			message = "no run " + r.o.run + " in " + filepath.Join(prepDir(repo), "runs")
		}
		return fail(2, message, "ls "+filepath.Join(prepDir(repo), "runs"), nil)
	}
	m := readManifest(repo, name)
	d := m.data
	if t := d["undoneAt"]; t != nil {
		return fail(3, "run "+m.id+" was undone at "+text(t, ""), "ls "+filepath.Dir(m.file), nil)
	}
	head := git(repo, "rev-parse", "-q", "--verify", "HEAD")
	b := obj(d["board"])
	a := undoPlan{}
	from, commit := as[string](d["head"]), as[string](d["commit"])
	if commit != "" {
		if head != commit {
			return fail(3, "HEAD has moved on from run "+m.id+"'s commit "+short(commit)+", and undo takes back only the run's own commits", "git log --oneline "+short(commit)+"..HEAD", nil)
		}
		parent := git(repo, "rev-parse", "-q", "--verify", commit+"^")
		if (b != nil && b["from"] != d["head"]) || parent != text(b["to"], from) {
			rangeStart := ""
			if from != "" {
				rangeStart = short(from) + ".."
			}
			return fail(3, "commits that aren't run "+m.id+"'s sit between its own, and undo takes back only the run's own commits", "git log --oneline "+rangeStart+short(commit), nil)
		}
		logArgs := []string{"log", "--format=%h %s"}
		if from != "" {
			logArgs = append(logArgs, from+".."+commit)
			a.ref = []string{"git", "update-ref", "-m", "prep undo", "HEAD", from, commit}
			a.index = []string{"git", "restore", "--source=" + from, "--staged", "--pathspec-from-file=-", "--pathspec-file-nul"}
			a.indexShow = "git restore --source=" + short(from) + " --staged -- $(git diff --name-only " + short(from) + " " + short(commit) + ")"
			a.input = capture(repo, "git", "diff", "--name-only", "-z", "--no-renames", from, commit).out
		} else {
			a.ref = []string{"git", "update-ref", "-d", "HEAD", commit}
			a.index = []string{"git", "rm", "-r", "-q", "--cached", "--ignore-unmatch", "--pathspec-from-file=-", "--pathspec-file-nul"}
			a.indexShow = "git rm -r -q --cached -- $(git ls-tree -r --name-only " + short(commit) + ")"
			a.input = capture(repo, "git", "ls-tree", "-r", "-z", "--name-only", commit).out
		}
		a.log = strings.Split(git(repo, logArgs...), "\n")
	}
	common := git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir")
	kitchen := as[string](d["kitchen"])
	a.service = d["loginExisted"] == false && (d["serviceInstalled"] == true || has(plist(kitchen)))
	a.stop = d["displayStarted"] == true && d["displayRunning"] != true
	a.keychain = d["keychainExisted"] == false && capture(repo, keychain("find", kitchen)...).exit == 0
	if set := as[string](d["hooksPathSet"]); set != "" && git(repo, "config", "--get", "core.hooksPath") == set {
		x := []string{"git", "config", "--unset", "core.hooksPath"}
		if old := as[string](d["hooksPathBefore"]); old != "" {
			x = []string{"git", "config", "core.hooksPath", old}
		}
		a.hooks = append(a.hooks, x)
		if d["chainSet"] == true {
			a.hooks = append(a.hooks, []string{"git", "config", "--unset", "jstack.hooks.chain"})
		}
	}
	valid := func(p string) bool {
		if p == "" || filepath.IsAbs(p) || filepath.Clean(p) != p || p == "." || p == ".." || strings.HasPrefix(p, "../") || p == ".git" || strings.HasPrefix(p, ".git/") {
			return false
		}
		// A tracked file may itself be a symlink; its parent must still be in the kitchen.
		for dir := filepath.Dir(p); dir != "."; dir = filepath.Dir(dir) {
			resolved, err := filepath.EvalSymlinks(filepath.Join(repo, dir))
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			if err != nil {
				return false
			}
			return strings.HasPrefix(resolved, repo+string(filepath.Separator))
		}
		return true
	}
	bad := func(p string) int {
		return fail(3, "run "+m.id+" names a path outside its kitchen: "+p, "cat "+quote(m.file), nil)
	}
	if b != nil {
		var paths []string
		changed := false
		first := ".plans"
		for i, item := range as[[]any](b["files"]) {
			f := obj(item)
			p := as[string](f["path"])
			if !valid(p) {
				return bad(p)
			}
			if i == 0 {
				first = p
			}
			if sha := digest(filepath.Join(repo, p)); sha != nil {
				paths = append(paths, p)
				changed = changed || sha != f["sha"]
			}
		}
		if (commit == "" && head != text(b["to"], "")) || changed {
			a.kept = append(a.kept, filepath.Dir(first))
		} else {
			if commit == "" && b["to"] != b["from"] {
				x := []string{"git", "update-ref", "-m", "prep undo", "HEAD", as[string](b["from"]), as[string](b["to"])}
				if b["from"] == nil {
					x = []string{"git", "update-ref", "-d", "HEAD", as[string](b["to"])}
				}
				a.board = append(a.board, x)
				if len(paths) > 0 {
					a.board = append(a.board, append([]string{"git", "rm", "-q", "--cached", "--ignore-unmatch", "--"}, paths...))
				}
			}
			a.remove = append(a.remove, paths...)
			if key := as[string](b["key"]); key != "" {
				if key != filepath.Join(common, "jstack/card.key") {
					return bad(key)
				}
				if has(key) {
					a.keys = append(a.keys, undoKey{key, "the card key"})
				}
			}
		}
	}
	if pub := filepath.Join(common, "jstack/owner.pub"); d["ownerPubExisted"] == false && common != "" && has(pub) {
		a.keys = append(a.keys, undoKey{pub, "the owner key's public half"})
	}
	files := obj(d["files"])
	for _, p := range keys(files) {
		if !valid(p) {
			return bad(p)
		}
		f := obj(files[p])
		file := filepath.Join(repo, p)
		now := digest(file)
		if f["kind"] == "created" && now == nil {
			continue
		}
		if now != f["sha"] {
			a.kept = append(a.kept, p)
		} else if f["kind"] == "created" {
			a.remove = append(a.remove, p)
		} else if before, ok := f["before"].(string); ok {
			if info, err := os.Lstat(file); err == nil && info.Mode()&os.ModeSymlink != 0 {
				return bad(p)
			}
			a.rewrite = append(a.rewrite, [2]string{p, before})
		} else {
			a.restore = append(a.restore, p)
		}
	}
	existed := obj(d["existed"])
	for _, p := range keys(existed) {
		if !valid(p) {
			return bad(p)
		}
		if existed[p] == false && r.has(p) {
			a.extra = append(a.extra, p)
		}
	}
	r.note("undo run " + m.id + " in " + repo + ", newest step first:")
	if commit != "" {
		r.note(fmt.Sprintf("run %s: it takes off the run's %d commits: %s", quote(a.ref...), len(a.log), strings.Join(a.log, "; ")))
		label := short(from)
		if label == "" {
			label = "nothing"
		}
		r.note("run " + a.indexShow + ": the index goes back to " + label)
	}
	removeService := showDash("service", "remove")
	stop := showDash("stop")
	deleteKeychain := keychain("delete", kitchen)
	if a.service {
		r.note("run " + quote(removeService...) + ": it removes " + plist(kitchen) + ", which the run made")
	}
	if a.stop {
		r.note("run " + quote(stop...))
	}
	if a.keychain {
		r.note("run " + quote(deleteKeychain...) + ": the run made that Keychain item")
	}
	for _, x := range a.hooks {
		r.note("run " + quote(x...) + ": the run set git's core.hooksPath")
	}
	for _, x := range a.board {
		r.note("run " + quote(x...) + ": the run committed the board")
	}
	for _, k := range a.keys {
		r.note("delete " + k.path + ", " + k.what + " the run made")
	}
	if len(a.restore) > 0 {
		r.note(fmt.Sprintf("restore %d changed files from %s", len(a.restore), short(from)))
	}
	for _, x := range a.rewrite {
		r.note("put back " + x[0] + " as it was before the run")
	}
	if len(a.remove) > 0 {
		r.note(fmt.Sprintf("delete %d files the run made", len(a.remove)))
	}
	for _, p := range a.extra {
		info, err := os.Stat(filepath.Join(repo, p))
		check(err)
		if info.IsDir() {
			p += "/"
		}
		r.note("delete " + p + ", which the run made")
	}
	for _, p := range a.kept {
		r.note("keep "+p+": edited since the run", "warn")
	}
	if r.o.dry {
		return r.end(0, "dry run: nothing undone")
	}
	if !r.confirm(1, "undo", "Undo run "+m.id+"?", true) {
		return r.end(0, "left as it is")
	}
	r.openLog(m.id)
	const log = "undo.log"
	var failures, took []string
	sh := func(in invocation) bool {
		x := r.logged(log, in)
		if r.ctx.Err() != nil {
			panic(stopped{x.cmd})
		}
		if x.exit != 0 {
			failures = append(failures, x.cmd)
		}
		return x.exit == 0
	}
	each := func(argv [][]string) bool {
		ok := true
		for _, x := range argv {
			ok = sh(invocation{args: x}) && ok
		}
		return ok
	}
	logPath := filepath.Join(r.logDir, log)
	if commit != "" {
		if !sh(invocation{args: a.ref}) || !sh(invocation{args: a.index, input: a.input, show: a.indexShow}) {
			return fail(1, "run "+m.id+"'s commits didn't come off, so undo changed nothing else", failures[0], logPath)
		}
		ids := make([]string, len(a.log))
		for i, l := range a.log {
			ids[i], _, _ = strings.Cut(l, " ")
		}
		took = append(took, fmt.Sprintf("its %d commits (%s)", len(ids), strings.Join(ids, ", ")))
	}
	if a.service && each([][]string{removeService}) {
		took = append(took, "the LaunchAgent")
	}
	if a.stop && each([][]string{stop}) {
		took = append(took, "the display it started")
	}
	if a.keychain && each([][]string{deleteKeychain}) {
		took = append(took, "the Keychain item")
	}
	if len(a.hooks) > 0 && each(a.hooks) {
		took = append(took, "git's core.hooksPath")
	}
	if len(a.board) > 0 && each(a.board) {
		took = append(took, "the board's commits")
	}
	line := func(s string) { r.event("line", fields{"stream": "out", "text": s}) }
	remove := func(p string) {
		if err := os.Remove(p); !errors.Is(err, os.ErrNotExist) {
			check(err)
		}
	}
	for _, k := range a.keys {
		remove(k.path)
		_ = os.Remove(filepath.Dir(k.path))
		line("deleted " + k.path)
		took = append(took, k.what)
	}
	if len(a.restore) > 0 {
		sh(invocation{args: append([]string{"git", "restore", "--source=" + from, "--"}, a.restore...)})
	}
	for _, x := range a.rewrite {
		write(filepath.Join(repo, x[0]), x[1])
		line("put back " + x[0])
	}
	for _, p := range a.remove {
		remove(filepath.Join(repo, p))
		line("deleted " + p)
	}
	for _, p := range a.extra {
		check(os.RemoveAll(filepath.Join(repo, p)))
		line("deleted " + p)
	}
	for _, paths := range [][]string{a.remove, a.extra} {
		for _, p := range paths {
			for dir := filepath.Dir(filepath.Join(repo, p)); dir != repo; dir = filepath.Dir(dir) {
				// os.Remove can also remove a file; prune only actual directories.
				info, err := os.Lstat(dir)
				if err != nil || !info.IsDir() || os.Remove(dir) != nil {
					break
				}
			}
		}
	}
	if n := len(a.restore) + len(a.rewrite) + len(a.remove) + len(a.extra); n > 0 {
		label := "files"
		if len(a.extra) > 0 {
			label = "files and folders"
		}
		took = append(took, fmt.Sprintf("the %d %s it wrote", n, label))
	}
	m.set(fields{"undoneAt": iso()})
	what := "nothing was left to take back"
	if len(took) > 0 {
		what = "took back " + and(took)
	}
	kept := ""
	if len(a.kept) > 0 {
		kept = "; kept " + and(a.kept) + ", edited since the run"
	}
	if len(failures) > 0 {
		return fail(1, "run "+m.id+": "+what+kept+", but "+failures[0]+" failed", failures[0], logPath)
	}
	r.event("done", fields{"ms": int64(0), "summary": what + kept})
	bin := "prep"
	if oct := as[string](d["oct"]); oct != "" {
		var err error
		bin, err = filepath.Rel(r.cwd, filepath.Join(oct, "prep/prep"))
		check(err)
		if !strings.HasPrefix(bin, ".") && !filepath.IsAbs(bin) {
			bin = "./" + bin
		}
	}
	args := []string{bin}
	if r.cwd != repo {
		args = append(args, "--repo", repo)
	}
	return r.end(0, "undid run "+m.id+": "+what+kept+". To set the kitchen up again: "+quote(args...))
}

func keys(m fields) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
func and(xs []string) string {
	if len(xs) < 2 {
		return strings.Join(xs, "")
	}
	return strings.Join(xs[:len(xs)-1], ", ") + " and " + xs[len(xs)-1]
}
