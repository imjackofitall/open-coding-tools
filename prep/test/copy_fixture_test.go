package main

import (
	"errors"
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
	if _, ok := copyCommands[args[0]]; !ok {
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
	os.Exit(runCopyCLIWithApproval(args, func(dir string) error {
		target, err := filepath.EvalSymlinks(dir)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, target)
		if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return errors.New("not in the fixture tree")
		}
		return nil
	}))
}
