package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const planningOperation = "planning:"

type planningRegistration struct {
	Ref      string `json:"ref"`
	Baseline string `json:"baseline"`
	GitID    string `json:"gitIdentity"`
}

type planningObservation struct {
	Ref      string `json:"ref"`
	Revision string `json:"revision"`
}

func openPlanningGit(directory string) (*os.File, string, error) {
	gitDir := filepath.Join(directory, ".git")
	dir, id, err := openDirectory(gitDir)
	if err != nil {
		return nil, "", fmt.Errorf("planning requires a standalone Git checkout: %w", err)
	}
	fi, err := dir.Stat()
	if err != nil || fi.Mode().Perm() != 0700 || int(fi.Sys().(*syscall.Stat_t).Uid) != os.Geteuid() || !localFilesystem(gitDir) {
		dir.Close()
		return nil, "", fmt.Errorf("planning requires an owner-controlled 0700 .git directory on a local filesystem")
	}
	if err := trustedDirectories(gitDir, os.Geteuid()); err != nil {
		dir.Close()
		return nil, "", err
	}
	if _, err := os.Lstat(filepath.Join(gitDir, "commondir")); !errors.Is(err, os.ErrNotExist) {
		dir.Close()
		return nil, "", fmt.Errorf("planning requires its own Git common directory")
	}
	return dir, id, nil
}

func readPlanningTip(directory, ref string) (_ string, _ string, retErr error) {
	if !strings.HasPrefix(ref, "refs/") || len(ref) > 128 {
		return "", "", fmt.Errorf("register a full planning ref of at most 128 bytes")
	}
	dir, identity, err := openPlanningGit(directory)
	if err != nil {
		return "", "", err
	}
	defer dir.Close()
	cwd, err := os.Open(".")
	if err != nil {
		return "", "", err
	}
	defer cwd.Close()
	if err := dir.Chdir(); err != nil {
		return "", "", err
	}
	defer func() { retErr = errors.Join(retErr, cwd.Chdir()) }()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	git := func(args ...string) ([]byte, error) {
		argv := append([]string{"--no-replace-objects", "--no-lazy-fetch", "--git-dir=."}, args...)
		cmd := exec.CommandContext(ctx, "/usr/bin/git", argv...)
		cmd.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1", "GIT_ALLOW_PROTOCOL="}
		return cmd.Output()
	}
	tip, err := git("show-ref", "--verify", "--hash", "--", ref)
	if err != nil {
		return "", "", fmt.Errorf("missing planning ref %s: %w", ref, err)
	}
	revision := strings.TrimSpace(string(tip))
	if kind, err := git("cat-file", "-t", revision); err != nil || string(kind) != "commit\n" {
		return "", "", fmt.Errorf("planning ref %s must name a direct commit", ref)
	}
	current, currentID, err := openPlanningGit(directory)
	if err != nil {
		return "", "", err
	}
	current.Close()
	if currentID != identity {
		return "", "", fmt.Errorf("planning Git directory changed while reading %s", ref)
	}
	return revision, identity, nil
}

func (g registration) checkPlanningWork(r run) error {
	var request planningObservation
	if json.Unmarshal([]byte(r.Request.Input), &request) != nil || request.Ref != g.Planning.Ref ||
		r.Request.Operation != planningOperation+request.Ref+":"+request.Revision {
		return fmt.Errorf("planning launch requires a registered observation")
	}
	revision, gitID, err := readPlanningTip(g.Directory, request.Ref)
	if err != nil {
		return err
	}
	if gitID != g.Planning.GitID {
		return fmt.Errorf("registered planning Git directory changed")
	}
	if revision != request.Revision {
		return fmt.Errorf("planning ref advanced before the comparison started")
	}
	return nil
}

// Requirement: PEN-4 A missed planning observation admits one comparison
// Reconcile and live observation use the same registered ref and exact revision as the operation key.
// Relied on: PEN-4 TestPEN_4PlanningWakeRecoversOnceAcrossControllers
func (s store) queuePlanning(project string, g registration) (*observed, error) {
	dir, id, err := openDirectory(g.Directory)
	if err != nil {
		return nil, err
	}
	dir.Close()
	if id != g.DirectoryID {
		return nil, fmt.Errorf("registered planning checkout changed")
	}
	ref := g.Planning.Ref
	revision, gitID, err := readPlanningTip(g.Directory, ref)
	if err != nil {
		return nil, err
	}
	if gitID != g.Planning.GitID {
		return nil, fmt.Errorf("registered planning Git directory changed")
	}
	if revision == g.Planning.Baseline {
		return nil, nil
	}
	input, err := json.Marshal(planningObservation{ref, revision})
	if err != nil {
		return nil, err
	}
	r, err := s.submit(request{project, "chiperus", planningOperation + ref + ":" + revision, string(input)})
	if err != nil {
		return nil, err
	}
	result := s.observe(r)
	return &result, nil
}

func (s store) observePlanningProjects() error {
	files, err := os.ReadDir(s.root)
	if err != nil {
		return err
	}
	var failures error
	for _, file := range files {
		project, prefix := strings.CutPrefix(file.Name(), "grant-")
		project, planning := strings.CutSuffix(project, "--chiperus.json")
		if !prefix || !planning || !projectName.MatchString(project) {
			continue
		}
		g, err := readRecord[registration](s, file.Name())
		if err == nil && !g.Revoked && g.Planning != nil {
			_, err = s.queuePlanning(project, g)
		}
		if err != nil {
			failures = errors.Join(failures, fmt.Errorf("%s: %w", project, err))
		}
	}
	return failures
}
