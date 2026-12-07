package main

import (
	"archive/tar"
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestManagedLandingGuestRejectsUnpinnedBundleBytes(t *testing.T) {
	var data bytes.Buffer
	w := tar.NewWriter(&data)
	body := []byte("printf PASS\\n")
	if err := w.WriteHeader(&tar.Header{Name: "0.input", Size: int64(len(body)), Mode: 0600}); err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write(body); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	req := request{Files: []checkFile{{Path: "check.sh", Blob: strings.Repeat("1", 40), Executable: true}}, Checks: [][]string{{"check.sh"}}}
	if err := unpackBundle(tar.NewReader(&data), filepath.Join(t.TempDir(), "acceptance"), req); err == nil || !strings.Contains(err.Error(), "differs from its pinned blob") {
		t.Fatalf("replacement check bytes were accepted: %v", err)
	}
}

func TestManagedLandingGuestConsumesHostFixture(t *testing.T) {
	fixtures := os.Getenv("JSTACK_REVIEW_FIXTURE")
	if fixtures == "" {
		t.Skip("run the host snapshot test with JSTACK_REVIEW_FIXTURE set to a private empty directory first")
	}
	for _, v := range []struct {
		name string
		exit int
	}{{"A", 23}, {"B", 0}} {
		t.Run(v.name, func(t *testing.T) {
			input, err := os.Open(filepath.Join(fixtures, v.name+".tar"))
			if err != nil {
				t.Fatal(err)
			}
			defer input.Close()
			work, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			result, err := landingChecks(input, work, runner{tools: work, run: sandboxCheck, imageOwned: imageOwned})
			if err != nil || !slices.Equal(result.Exits, []int{v.exit}) {
				t.Fatalf("wrong measured exit for candidate %s: %+v %v", v.name, result, err)
			}
			if _, err := os.Stat(filepath.Join(work, "step-1")); !os.IsNotExist(err) {
				t.Fatalf("the writable step survived: %v", err)
			}
			t.Logf("project=%s base=%s candidate=%s checkRevision=%s policy=%s allocation=%s exit=%d",
				result.Project, result.Base, result.Head, result.CheckRevision, result.Policy, result.Allocation, result.Exits[0])
		})
	}
}
