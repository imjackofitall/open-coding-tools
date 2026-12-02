package main

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

type manifest struct {
	file, repo, id string
	data           fields
	base           fields
	watch          fields
}

func prepDir(repo string) string { return filepath.Join(repo, ".scratch/prep") }

func ensureDir(repo string) string {
	dir := prepDir(repo)
	mkdir(filepath.Join(dir, "runs"))
	ignore := filepath.Join(dir, ".gitignore")
	if !has(ignore) {
		write(ignore, "*\n")
	}
	return dir
}

func digest(file string) any {
	f, err := os.Open(file)
	if err != nil {
		return nil
	}
	defer f.Close()
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return nil
	}
	return fmt.Sprintf("%x", h.Sum(nil))
}

func writeState(repo string, patch fields) {
	p := filepath.Join(ensureDir(repo), "state.json")
	state := decode(as[string](read(p)))
	if state == nil {
		state = fields{}
	}
	for k, v := range patch {
		state[k] = v
	}
	write(p, pretty(state))
}

func newManifest(repo, id string, data fields, ignored, watch []string) *manifest {
	file := filepath.Join(ensureDir(repo), "runs", id+".json")
	data["id"], data["repo"], data["steps"], data["files"], data["startedAt"] = id, repo, []any{}, fields{}, iso()
	_, status := porcelain(repo)
	base := fields{}
	for p, xy := range status {
		base[p] = xy
	}
	data["head"], data["status"] = nullable(git(repo, "rev-parse", "HEAD")), base
	existed := fields{}
	for _, p := range ignored {
		existed[p] = has(filepath.Join(repo, p))
	}
	data["existed"] = existed
	m := &manifest{repo: repo, id: id, file: file, data: data, base: base}
	m.watchFiles(watch)
	m.save()
	return m
}

func (m *manifest) watchFiles(watch []string) {
	m.watch = fields{}
	for _, p := range watch {
		if obj(m.data["files"])[p] == nil {
			m.watch[p] = read(filepath.Join(m.repo, p))
		}
	}
}

func (m *manifest) set(patch fields) {
	for k, v := range patch {
		m.data[k] = v
	}
	m.save()
}
func (m *manifest) save() { write(m.file, pretty(m.data)) }

func (m *manifest) step(record fields) {
	names, now := porcelain(m.repo)
	files := obj(m.data["files"])
	touched := 0
	for _, p := range names {
		if files[p] != nil || m.base[p] != nil {
			continue
		}
		k := "changed"
		if xy := now[p]; xy == "??" {
			k = "created"
		} else if strings.Contains(xy, "D") {
			k = "deleted"
		}
		files[p] = fields{"kind": k, "step": record["n"]}
		touched++
	}
	for p, before := range m.watch {
		if files[p] != nil || m.base[p] != nil || before == read(filepath.Join(m.repo, p)) {
			continue
		}
		f := fields{"kind": "created", "step": record["n"]}
		if before != nil {
			f["kind"], f["before"] = "changed", before
		}
		files[p] = f
		touched++
	}
	for p, f := range files {
		obj(f)["sha"] = digest(filepath.Join(m.repo, p))
	}
	record["files"] = touched
	m.data["steps"] = append(as[[]any](m.data["steps"]), record)
	m.save()
}

func listRuns(repo string) []string {
	entries, _ := os.ReadDir(filepath.Join(prepDir(repo), "runs"))
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".json") {
			names = append(names, e.Name())
		}
	}
	return names
}

func readManifest(repo, name string) *manifest {
	file := filepath.Join(prepDir(repo), "runs", name)
	b, err := os.ReadFile(file)
	check(err)
	data := decode(string(b))
	if data == nil {
		check(fmt.Errorf("invalid run record %s", file))
	}
	return &manifest{repo: repo, id: as[string](data["id"]), file: file, data: data, base: obj(data["status"])}
}

func openRun(repo string) *manifest {
	names := listRuns(repo)
	if len(names) == 0 {
		return nil
	}
	m := readManifest(repo, names[len(names)-1])
	if m.data["route"] == "kitchen" && m.data["undoneAt"] == nil && m.data["commit"] == nil {
		return m
	}
	return nil
}

func short(s string) string { return s[:min(len(s), 7)] }
