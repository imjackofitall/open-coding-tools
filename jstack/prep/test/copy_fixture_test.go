package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// This test executable exercises the actual copy verbs without reading owner grants.
// Its location binds the approval to the fixture tree, even when invoked via a symlink.
func TestMain(_ *testing.M) {
	args := os.Args[1:]
	if len(args) == 0 {
		os.Exit(2)
	}
	_, copyVerb := copyCommands[args[0]]
	remove := args[0] == "fixture-remove" && len(args) == 2
	if !copyVerb && !remove {
		os.Exit(2)
	}
	exe, err := os.Executable()
	if err != nil {
		panic(err)
	}
	exe, err = filepath.EvalSymlinks(exe)
	if err != nil {
		panic(err)
	}
	root := filepath.Dir(filepath.Dir(exe))
	allowed := func(dir string) (string, error) {
		target, err := filepath.EvalSymlinks(dir)
		if err != nil {
			return "", err
		}
		rel, err := filepath.Rel(root, target)
		if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return "", errors.New("not in the fixture tree")
		}
		return target, nil
	}
	if remove {
		target, err := allowed(args[1])
		if err == nil {
			err = copyFixtureRemove(target)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(3)
		}
		os.Exit(0)
	}
	os.Exit(runCopyCLIWithApproval(args, func(dir string) (*adoptionJournal, error) {
		target, err := allowed(dir)
		if err != nil || os.Getenv("PREP_FIXTURE_ADOPTION") != "1" {
			return nil, err
		}
		c, err := initAdoptionCheckout(target)
		if err != nil {
			return nil, err
		}
		repo, err := initBoundGit(c)
		if err != nil {
			return nil, err
		}
		defer repo.Close()
		id, err := initReadMarker(repo)
		if err != nil {
			return nil, err
		}
		return initOpenAdoption(c, id)
	}))
}

func copyFixtureRemove(target string) error {
	c, err := initAdoptionCheckout(target)
	if err != nil {
		return err
	}
	repo, err := initBoundGit(c)
	if err != nil {
		return err
	}
	defer repo.Close()
	grants := filepath.Join(c.Common, "fixture-grants")
	if id, err := initReadMarker(repo); err == nil {
		if err := os.MkdirAll(grants, 0700); err != nil {
			return err
		}
		g := initGrant{Root: c.Root, Common: c.Common, Device: c.Device, Inode: c.Inode, Installation: id}
		b, err := json.Marshal(initSignedGrant{Grant: g})
		if err != nil {
			return err
		}
		if err := os.WriteFile(initRecord(c, grants), b, 0600); err != nil {
			return err
		}
	}
	return initRevoke(c, grants)
}
