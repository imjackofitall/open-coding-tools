package main

import (
	"errors"
	"os"
	"path/filepath"
)

func refuseManagedPlans(root string, classify func(string) (destinationState, error)) error {
	cwd, err := os.Getwd()
	if err != nil {
		return err
	}
	cwd, err = filepath.EvalSymlinks(cwd)
	if err != nil || cwd != root {
		return errors.New("cannot verify the original checkout for this staged commit")
	}
	state, err := classify(root)
	if err != nil {
		return err
	}
	if state == destinationProtectedPlans {
		return errors.New("this private plans checkout is protected; use the installed plans writer instead of a direct commit")
	}
	return nil
}
