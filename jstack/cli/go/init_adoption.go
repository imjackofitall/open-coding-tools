package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
)

const initAdoptionFile = "jstack-adoption.json"

// Lock the actual Git directory so there is no lock file left on removal and
// a linked station cannot acquire a different lock for the same grant.
func initCheckoutLock(c initCheckout, mode int) (*os.File, error) {
	git, err := initBoundGit(c)
	if err != nil {
		return nil, err
	}
	defer git.Close()
	lock, err := git.Open(".")
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), mode); err != nil {
		lock.Close()
		return nil, err
	}
	return lock, nil
}

type adoptionStamp struct {
	Kind  string      `json:"kind,omitempty"`
	Mode  os.FileMode `json:"mode,omitempty"`
	Value string      `json:"value,omitempty"`
}

type adoptionChange struct {
	Before    adoptionStamp   `json:"before"`
	Contents  []byte          `json:"contents,omitempty"`
	Installed []adoptionStamp `json:"installed"`
}

type adoptionState struct {
	Installation string                    `json:"installation"`
	Files        map[string]adoptionChange `json:"files"`
	Config       map[string]adoptionChange `json:"config"`
	Dirs         map[string]bool           `json:"dirs"`
}

type adoptionJournal struct {
	checkout *os.Root
	git      *os.Root
	lock     *os.File
	state    adoptionState
}

func initOpenAdoption(c initCheckout, installation string) (*adoptionJournal, error) {
	j := &adoptionJournal{state: adoptionState{installation, map[string]adoptionChange{}, map[string]adoptionChange{}, map[string]bool{}}}
	var err error
	j.git, err = initBoundGit(c)
	if err != nil {
		return nil, err
	}
	j.checkout, err = os.OpenRoot(c.Root)
	if err == nil {
		err = j.load(installation)
	}
	if err != nil {
		j.close()
		return nil, err
	}
	return j, nil
}

func (j *adoptionJournal) close() {
	if j == nil {
		return
	}
	if j.checkout != nil {
		j.checkout.Close()
	}
	j.git.Close()
	if j.lock != nil {
		j.lock.Close()
	}
}

func (j *adoptionJournal) load(installation string) error {
	f, err := j.git.OpenFile(initAdoptionFile, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() > 32<<20 {
		return errors.New("invalid adoption receipt file")
	}
	if err := json.NewDecoder(io.LimitReader(f, 32<<20)).Decode(&j.state); err != nil {
		return err
	}
	if j.state.Installation != installation || j.state.Files == nil || j.state.Config == nil || j.state.Dirs == nil {
		return errors.New("adoption receipt belongs to a different checkout approval")
	}
	return nil
}

func (j *adoptionJournal) save() error {
	tmp := ".jstack-adoption-" + rand.Text()
	f, err := j.git.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer j.git.Remove(tmp)
	if err := errors.Join(json.NewEncoder(f).Encode(j.state), f.Close()); err != nil {
		return err
	}
	return j.git.Rename(tmp, initAdoptionFile)
}

func adoptionPath(rel string) bool {
	if !filepath.IsLocal(rel) || filepath.Clean(rel) != rel {
		return false
	}
	return strings.HasPrefix(rel, "kitchen/") || strings.HasPrefix(rel, "dashboard/") && !strings.HasPrefix(rel, "dashboard/adapters/") && rel != "dashboard/dash.config.ts" ||
		strings.HasPrefix(rel, copySkillsDir+"/") && filepath.Dir(rel) == copySkillsDir ||
		rel == copyCheckoutLock || rel == ".claude/settings.json" || rel == ".omp/extensions/house-rules.ts" || rel == ".omp/extensions/jstack-todos.ts"
}

func (j *adoptionJournal) parents(rel string, record bool) error {
	for dir := filepath.Dir(rel); dir != "."; dir = filepath.Dir(dir) {
		st, err := j.checkout.Lstat(dir)
		if errors.Is(err, os.ErrNotExist) {
			if record {
				j.state.Dirs[dir] = true
			}
			continue
		}
		if err != nil || !st.IsDir() {
			return fmt.Errorf("adoption path crosses a non-directory: %s", dir)
		}
	}
	return nil
}

func (j *adoptionJournal) current(rel string, keep bool) (adoptionStamp, []byte, error) {
	st, err := j.checkout.Lstat(rel)
	if errors.Is(err, os.ErrNotExist) {
		return adoptionStamp{}, nil, nil
	}
	if err != nil {
		return adoptionStamp{}, nil, err
	}
	if st.Mode()&os.ModeSymlink != 0 {
		link, err := j.checkout.Readlink(rel)
		return adoptionStamp{Kind: "link", Value: link}, nil, err
	}
	if !st.Mode().IsRegular() {
		return adoptionStamp{}, nil, fmt.Errorf("adoption path is not a file or symlink: %s", rel)
	}
	f, err := j.checkout.OpenFile(rel, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return adoptionStamp{}, nil, err
	}
	defer f.Close()
	var snapshot bytes.Buffer
	hash := sha256.New()
	var out io.Writer = hash
	if keep {
		out = io.MultiWriter(hash, &snapshot)
	}
	if n, err := io.Copy(out, io.LimitReader(f, (8<<20)+1)); err != nil || n > 8<<20 {
		return adoptionStamp{}, nil, fmt.Errorf("cannot snapshot adoption file %s (limit 8 MiB)", rel)
	}
	return adoptionStamp{Kind: "file", Mode: st.Mode().Perm(), Value: hex.EncodeToString(hash.Sum(nil))}, snapshot.Bytes(), nil
}

func adoptionFile(mode os.FileMode, data []byte) adoptionStamp {
	return adoptionStamp{Kind: "file", Mode: mode, Value: fmt.Sprintf("%x", sha256.Sum256(data))}
}

func (j *adoptionJournal) mode(rel string) (os.FileMode, error) {
	st, err := j.checkout.Lstat(rel)
	if errors.Is(err, os.ErrNotExist) {
		return 0600, nil
	}
	if err != nil || !st.Mode().IsRegular() {
		return 0, fmt.Errorf("cannot replace adoption file %s", rel)
	}
	return st.Mode().Perm(), nil
}

func adoptionKnown(change adoptionChange, current adoptionStamp) bool {
	return change.Before == current || slices.Contains(change.Installed, current)
}

func adoptionEdited(rel string) error {
	return fmt.Errorf("%s was edited after adoption; save your edits and restore the managed version before retrying", rel)
}

// Publish the inverse before making changes. An interrupted write is safe to
// retry: every path is still either at its recorded before or installed value.
func (j *adoptionJournal) record(files, config map[string]adoptionStamp) error {
	for rel, next := range files {
		if !adoptionPath(rel) {
			return fmt.Errorf("unsafe adoption path %q", rel)
		}
		if err := j.parents(rel, true); err != nil {
			return err
		}
		change, exists := j.state.Files[rel]
		before, data, err := j.current(rel, !exists)
		if err != nil {
			return err
		}
		if !exists {
			change.Before, change.Contents = before, data
		} else if !adoptionKnown(change, before) {
			return adoptionEdited(rel)
		}
		if !adoptionKnown(change, next) {
			change.Installed = append(change.Installed, next)
		}
		j.state.Files[rel] = change
	}
	for key, next := range config {
		before, err := j.config(key)
		if err != nil {
			return err
		}
		change, exists := j.state.Config[key]
		if !exists {
			change.Before = before
		} else if !adoptionKnown(change, before) {
			return adoptionEdited(key)
		}
		if !adoptionKnown(change, next) {
			change.Installed = append(change.Installed, next)
		}
		j.state.Config[key] = change
	}
	if len(files)+len(config) == 0 {
		return nil
	}
	return j.save()
}

func (j *adoptionJournal) configCommand(key string, args ...string) (*exec.Cmd, error) {
	if key != "core.hooksPath" && key != "jstack.hooks.chain" {
		return nil, fmt.Errorf("unsafe adoption config key %q", key)
	}
	st, err := j.git.Lstat("config")
	if err != nil || !st.Mode().IsRegular() {
		return nil, errors.New("adoption requires a regular Git config file")
	}
	argv := append([]string{"config", "--file", filepath.Join(j.git.Name(), "config")}, args...)
	cmd := exec.Command("/usr/bin/git", argv...)
	cmd.Env = []string{"LC_ALL=C", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null"}
	return cmd, nil
}

func (j *adoptionJournal) config(key string) (adoptionStamp, error) {
	cmd, err := j.configCommand(key, "--null", "--get-all", key)
	if err != nil {
		return adoptionStamp{}, err
	}
	out, err := cmd.Output()
	if e, ok := err.(*exec.ExitError); ok && e.ExitCode() == 1 {
		return adoptionStamp{}, nil
	}
	if err != nil {
		return adoptionStamp{}, err
	}
	if bytes.Count(out, []byte{0}) != 1 || out[len(out)-1] != 0 {
		return adoptionStamp{}, fmt.Errorf("adoption needs one local value for %s", key)
	}
	return adoptionStamp{Kind: "config", Value: string(out[:len(out)-1])}, nil
}

// Restores every file and Git config entry the journal names. A path edited since adoption is someone else's: without
// leave, the restore refuses before changing anything; with leave, as a removal past its commit point does, it leaves
// that path as it is, names it, and restores the rest.
func (j *adoptionJournal) restore(leave bool) ([]string, error) {
	files := copyKeys(j.state.Files)
	keys := copyKeys(j.state.Config)
	var restoreFiles, restoreConfig, left []string
	for _, rel := range files {
		if !adoptionPath(rel) {
			return nil, fmt.Errorf("unsafe adoption path %q", rel)
		}
		if err := j.parents(rel, false); err != nil {
			return nil, err
		}
		current, _, err := j.current(rel, false)
		if err != nil {
			return nil, err
		}
		change := j.state.Files[rel]
		switch {
		case !adoptionKnown(change, current) && leave:
			left = append(left, rel)
		case !adoptionKnown(change, current):
			return nil, adoptionEdited(rel)
		case current != change.Before:
			restoreFiles = append(restoreFiles, rel)
		}
	}
	for _, key := range keys {
		current, err := j.config(key)
		if err != nil {
			return nil, err
		}
		change := j.state.Config[key]
		switch {
		case !adoptionKnown(change, current) && leave:
			left = append(left, key)
		case !adoptionKnown(change, current):
			return nil, adoptionEdited(key)
		case current != change.Before:
			restoreConfig = append(restoreConfig, key)
		}
	}
	for _, rel := range restoreFiles {
		if err := j.restoreFile(rel, j.state.Files[rel]); err != nil {
			return nil, err
		}
	}
	for _, key := range restoreConfig {
		before := j.state.Config[key].Before
		args := []string{"--unset-all", key}
		if before.Kind == "config" {
			args = []string{"--replace-all", key, before.Value}
		}
		cmd, err := j.configCommand(key, args...)
		if err == nil {
			err = cmd.Run()
		}
		if err != nil {
			return nil, fmt.Errorf("restore Git config %s: %w", key, err)
		}
	}
	// Only remove empty parents of paths we managed. Do not recursively delete
	// a directory that has since picked up the owner's files.
	var dirs []string
	for _, rel := range files {
		for dir := filepath.Dir(rel); dir != "."; dir = filepath.Dir(dir) {
			if j.state.Dirs[dir] {
				dirs = append(dirs, dir)
				delete(j.state.Dirs, dir)
			}
		}
	}
	slices.SortFunc(dirs, func(a, b string) int { return len(b) - len(a) })
	for _, dir := range dirs {
		st, err := j.checkout.Lstat(dir)
		if err == nil && st.IsDir() {
			err = j.checkout.Remove(dir)
		}
		if err != nil && !errors.Is(err, os.ErrNotExist) && !errors.Is(err, syscall.ENOTEMPTY) && !errors.Is(err, syscall.EEXIST) {
			return nil, err
		}
	}
	if err := j.git.Remove(initAdoptionFile); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return left, nil
}

func (j *adoptionJournal) restoreFile(rel string, change adoptionChange) error {
	before := change.Before
	if before.Kind == "" {
		return j.checkout.Remove(rel)
	}
	if err := j.checkout.MkdirAll(filepath.Dir(rel), 0777); err != nil {
		return err
	}
	tmp := filepath.Join(filepath.Dir(rel), ".jstack-adoption-"+rand.Text())
	defer j.checkout.Remove(tmp)
	switch before.Kind {
	case "link":
		if err := j.checkout.Symlink(before.Value, tmp); err != nil {
			return err
		}
	case "file":
		if adoptionFile(before.Mode, change.Contents) != before {
			return fmt.Errorf("invalid preimage for %s", rel)
		}
		f, err := j.checkout.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		if _, err = f.Write(change.Contents); err == nil {
			err = f.Chmod(before.Mode)
		}
		if err := errors.Join(err, f.Close()); err != nil {
			return err
		}
	default:
		return fmt.Errorf("invalid adoption preimage type: %s", rel)
	}
	return j.checkout.Rename(tmp, rel)
}

func initCheckPrepUndone(root *os.Root, installation string) error {
	dir, err := root.Open(".scratch/prep/runs")
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer dir.Close()
	files, err := dir.ReadDir(-1)
	if err != nil {
		return err
	}
	slices.SortFunc(files, func(a, b os.DirEntry) int { return strings.Compare(b.Name(), a.Name()) })
	for _, file := range files {
		if !strings.HasSuffix(file.Name(), ".json") {
			continue
		}
		f, err := root.OpenFile(filepath.Join(".scratch/prep/runs", file.Name()), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
		if err != nil {
			return err
		}
		var run struct {
			ID, Repo, Route, Approval, UndoneAt string
		}
		err = json.NewDecoder(io.LimitReader(f, 16<<20)).Decode(&run)
		f.Close()
		if err != nil {
			return fmt.Errorf("cannot read Prep receipt %s: %w", file.Name(), err)
		}
		if run.Repo == root.Name() && run.Route == "kitchen" && run.Approval == installation && run.UndoneAt == "" {
			return fmt.Errorf("approval revoked; run prep undo %s, then retry jstack init --remove to finish cleanup", shellQuote(run.ID))
		}
	}
	return nil
}
