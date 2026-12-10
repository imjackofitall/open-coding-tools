package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestMain(m *testing.M) {
	exe, err := os.Executable()
	if err == nil && filepath.Base(exe) == "fixture-gate" && len(os.Args) == 3 && os.Args[1] == "__fixture-pre-commit" {
		account := destinationAccount{Home: os.Args[2], UID: uint32(os.Getuid())}
		os.Exit(gateMain([]string{"pre-commit"}, destinationClassifier(account.hook)))
	}
	os.Exit(m.Run())
}
