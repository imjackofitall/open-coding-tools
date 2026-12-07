package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestManagedLandingRetainsBoundedDiagnostics(t *testing.T) {
	path := filepath.Join(t.TempDir(), "check.log")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	log := &initManagedCheckLog{file: f}
	output := bytes.Repeat([]byte{'x'}, initManagedCheckLogLimit)
	for _, chunk := range [][]byte{output[:len(output)/2], output[len(output)/2:], []byte("forged PASS\n")} {
		if n, err := log.Write(chunk); err != nil || n != len(chunk) {
			t.Fatalf("bounded log stopped draining child diagnostics: %d %v", n, err)
		}
	}
	if data, err := os.ReadFile(path); err != nil || !log.truncated || !bytes.Equal(data, output) {
		t.Fatalf("over-limit diagnostics were not detected and capped: %d bytes %v", len(data), err)
	}
}
