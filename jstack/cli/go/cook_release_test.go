package main

import (
	"encoding/json"
	"io"
	"io/fs"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func TestChefStationRelease(t *testing.T) {
	for _, tc := range []struct{ name, code string }{
		{"clean stopped and unsealed", ""},
		{"reconcile cleared the holder", ""},
		{"dirty", "dirty"},
		{"running process group", "not-stopped"},
		{"sealed allocation", "sealed"},
		{"replaced worktree", "wrong-station"},
		{"replaced Git directory", "wrong-station"},
		{"missing allocation identity", "wrong-station"},
		{"adopt legacy identity", ""},
		{"adopt legacy identity changed after signing", "wrong-station"},
		{"adopt already recorded identity", "identity-already-recorded"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newChefFixture(t)
			f.bind("fixture")
			b := f.live()
			code := f.place.code
			const slice = "PIL-1"
			station := stationPath(code, slice)
			head := strings.TrimSpace(chefTestGit(t, "-C", code.Root, "rev-parse", "HEAD"))
			allocation := newAllocation()
			f.place.host.Home = t.TempDir()
			shim := filepath.Join(f.place.host.Home, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh")
			if err := os.MkdirAll(filepath.Dir(shim), 0700); err != nil {
				t.Fatal(err)
			}
			writeReleaseFixture(t, shim, []byte("exit 0\n"))
			launchPrepare(t.Context(), f.place.host, code, b, launchRecord{
				Allocation: allocation, Operation: "prepare-" + allocation, Kitchen: b.Binding.Kitchen,
				Card: slice, Slice: slice, Holder: "cook", Station: station, Base: head, Paths: []string{"notes"}, State: "admitted",
			})
			launch, found, err := launchRead(code, allocation)
			if err != nil || !found || launch.State != "prepared" {
				t.Fatalf("launch preparation: state %q, found %t, err %v", launch.State, found, err)
			}
			st, found, err := stationRead(code, slice)
			if err != nil || !found {
				t.Fatalf("station record: found %t, err %v", found, err)
			}

			// Keep the actual group alive on its pipe only in the running case.
			group := exec.Command("/bin/cat")
			group.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
			input, err := group.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			if err := group.Start(); err != nil {
				t.Fatal(err)
			}
			wait := func() { input.Close(); group.Wait() }
			id := &launchIdentity{Boot: bootSession(), PGID: group.Process.Pid, WatcherStart: procStart(group.Process.Pid)}
			if tc.code == "not-stopped" {
				t.Cleanup(wait)
			} else {
				wait()
			}

			launch.Identity, launch.State = id, "stopped"
			pinned := launch.StationIdentity
			switch tc.name {
			case "missing allocation identity", "adopt legacy identity", "adopt legacy identity changed after signing":
				launch.StationIdentity = nil
			}
			// A candidate from an earlier allocation can remain in the station record.
			st.State, st.Candidate, st.Reason = "unresolved", strings.Repeat("a", 40), "no completed journal"
			if tc.name == "reconcile cleared the holder" {
				st.Holder = ""
			}
			decision := finaliseDecision{Allocation: allocation, Base: head, Answer: "yes"}
			for file, value := range map[string]any{
				launchFile(code, allocation):   launch,
				stationFile(code, slice):       st,
				finaliseFile(code, allocation): decision,
			} {
				if err := recordCommit(code, "fixture", 0, file, value); err != nil {
					t.Fatal(err)
				}
			}
			sessions := filepath.Join(f.place.host.Home, ".chipolata-sessions")
			if err := os.Mkdir(sessions, 0700); err != nil {
				t.Fatal(err)
			}
			journal := filepath.Join(sessions, newAllocation()+".jsonl")
			writeReleaseFixture(t, journal, []byte("{\"type\":\"mutation-start\"}\n"))
			switch tc.name {
			case "replaced worktree":
				replaceReleaseWorktree(t, station)
			case "replaced Git directory":
				gitDir := filepath.Join(station, ".git")
				original := filepath.Join(t.TempDir(), "git")
				if err := os.Rename(gitDir, original); err != nil {
					t.Fatal(err)
				}
				if out, err := exec.Command("/bin/cp", "-R", original, gitDir).CombinedOutput(); err != nil {
					t.Fatalf("copying Git directory: %v: %s", err, out)
				}
			case "dirty":
				writeReleaseFixture(t, filepath.Join(station, "local.txt"), []byte("keep\n"))
			case "sealed allocation":
				file := filepath.Join(cookRecords(code), "review", allocation, "handin.json")
				if err := recordCommit(code, "fixture", 0, file, map[string]string{"candidate": head, "allocation": allocation}); err != nil {
					t.Fatal(err)
				}
			}
			unlock, err := cookSlotsLock(code)
			if err != nil {
				t.Fatal(err)
			}
			unlock()
			before := releaseFiles(t, cookRecords(code))
			work := releaseFiles(t, station)
			run := func(expected string) envelope {
				args := []string{"--slice", slice, "--allocation", allocation, "--head", expected}
				if strings.HasPrefix(tc.name, "adopt ") {
					args = append(args, "--adopt-identity", "current")
				}
				a := chefTestParse(t, "station release", args...)
				sign := chefTestSigner(f.key)
				if tc.name == "adopt legacy identity changed after signing" {
					sign = func(payloads ...[]byte) ([][]byte, error) {
						signatures, err := chefTestSigner(f.key)(payloads...)
						if err == nil {
							replaceReleaseWorktree(t, station)
						}
						return signatures, err
					}
				}
				return chefCLIExec(f.place, a, f.now, sign, nil, io.Discard)
			}
			got := run(head)
			if tc.code != "" {
				if got.Exit != 3 || len(got.Errors) != 1 || got.Errors[0].Code != tc.code {
					t.Errorf("release = %+v, want %s", got, tc.code)
				}
				if !maps.Equal(before, releaseFiles(t, cookRecords(code))) || !maps.Equal(work, releaseFiles(t, station)) {
					t.Error("a refused release changed files")
				}
				return
			}
			if got.Exit != 0 {
				t.Fatalf("release = %+v, want done", got)
			}
			receipt := got.Data.(opReply)
			var result struct {
				stationReleaseRequest
				State string
			}
			if err := json.Unmarshal(receipt.Result, &result); err != nil ||
				result.Slice != slice || result.Allocation != allocation || result.Head != head || result.State != "released" {
				t.Errorf("release result = %s, err %v", receipt.Result, err)
			}
			if len(receipt.Events) != 1 || receipt.Events[0].Outcome != "released" || receipt.Events[0].Subject != slice {
				t.Fatalf("release events = %+v", receipt.Events)
			}
			payload, err := json.Marshal(map[string]string{"record": receipt.Events[0].Record})
			if err != nil {
				t.Fatal(err)
			}
			reply, err := chefGetRecord(t.Context(), chefCall{code: code}, payload)
			if err != nil {
				t.Fatalf("read the release event's record: %v", err)
			}
			var read struct {
				Status string
				Result stationReleaseRecord
			}
			if err := json.Unmarshal(reply, &read); err != nil || read.Status != "done" ||
				read.Result.Allocation != allocation || read.Result.Head != head || read.Result.Operation != receipt.ID {
				t.Errorf("release event points to %s, got %s, err %v; want the durable release", receipt.Events[0].Record, reply, err)
			}
			if tc.name == "adopt legacy identity" {
				if pinned == nil || read.Result.Identity == nil || read.Result.Identity.repoIdentity() != *pinned {
					t.Errorf("release did not record both signed directory identities: %s", reply)
				}
			}
			released, found, err := stationRead(code, slice)
			if err != nil || !found || released.State != "released" || released.Holder != "" || released.Allocation != allocation {
				t.Errorf("station after release = %+v, found %t, err %v", released, found, err)
			}
			after := releaseFiles(t, cookRecords(code))
			if !maps.Equal(work, releaseFiles(t, station)) ||
				before[finaliseFile(code, allocation)] != after[finaliseFile(code, allocation)] ||
				before[launchFile(code, allocation)] != after[launchFile(code, allocation)] {
				t.Error("release changed the repository, finalise decision or old launch")
			}
			if data, err := os.ReadFile(journal); err != nil || string(data) != "{\"type\":\"mutation-start\"}\n" {
				t.Errorf("old journal = %q, err %v", data, err)
			}

			first, _ := json.Marshal(receipt)
			again := run(head)
			second, _ := json.Marshal(again.Data)
			if again.Exit != 0 || string(second) != string(first) {
				t.Errorf("repeat = %s, want %s", second, first)
			}
			conflict := run(strings.Repeat("b", 40))
			if conflict.Exit != 3 || len(conflict.Errors) != 1 || conflict.Errors[0].Code != "conflict" {
				t.Errorf("changed request = %+v, want conflict", conflict)
			}
			if !maps.Equal(after, releaseFiles(t, cookRecords(code))) || !maps.Equal(work, releaseFiles(t, station)) {
				t.Error("replaying the operation changed files")
			}
		})
	}
}

func replaceReleaseWorktree(t *testing.T, station string) {
	t.Helper()
	original := filepath.Join(t.TempDir(), "worktree")
	if err := os.Rename(station, original); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(station, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(original, ".git"), filepath.Join(station, ".git")); err != nil {
		t.Fatal(err)
	}
}

func writeReleaseFixture(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
}

func releaseFiles(t *testing.T, dir string) map[string]string {
	t.Helper()
	files := map[string]string{}
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := os.ReadFile(path)
		if err == nil {
			files[path] = string(data)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}
