package main

// What durable means (specifications/jstack/api-contract.md). One implementation for jstack and for the executive
// chef's go-core, which shares this file by source link.

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall"
)

// Writes a record file as "what durable means" sets out: a temporary file in the same folder, fully synced, then
// renamed (or, for an exclusive create, linked) into place, then the folder synced.
func durableWrite(dir, name string, value any, exclusive bool) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(data)
	if err = errors.Join(err, fullSync(tmp), tmp.Close()); err != nil {
		return err
	}
	target := filepath.Join(dir, name)
	if exclusive {
		err = os.Link(tmp.Name(), target)
	} else {
		err = os.Rename(tmp.Name(), target)
	}
	if err != nil {
		return err
	}
	return syncDir(dir)
}

// F_FULLFSYNC, so the data reaches the disk and not only its cache.
func fullSync(f *os.File) error {
	if _, _, errno := syscall.Syscall(syscall.SYS_FCNTL, f.Fd(), syscall.F_FULLFSYNC, 0); errno != 0 {
		return f.Sync()
	}
	return nil
}

func syncDir(dir string) error {
	f, err := os.Open(dir)
	if err != nil {
		return err
	}
	return errors.Join(fullSync(f), f.Close())
}
