package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
)

var errChipolataNoCompletion = errors.New("managed Chipolata did not provide a completion")

const initChipolataEvents = ".scratch/orchestration/events"
const initChipolataLogLimit = (1 << 20) + 3

func initChipolataUnresolved(host initHost, input initChipolataRequest, session string, cause error) error {
	pass := filepath.Join(input.Root, initChipolataEvents, input.Slice+".json")
	private := filepath.Join(host.Home, ".chipolata-sessions")
	if session == "" {
		session = "<sessionId>"
	}
	return fmt.Errorf("Chipolata hand-in unresolved for %s: %v; inspect station HEAD, pass %s, journal %s and check logs %s before relaunching",
		input.Slice, cause, pass, filepath.Join(private, session+".jsonl"), filepath.Join(private, session+".logs"))
}

type initChipolataCompletion struct {
	SessionID string          `json:"sessionId"`
	Commit    string          `json:"commit"`
	View      json.RawMessage `json:"view"`
}

type initChipolataAssignment struct {
	Slice        string `json:"slice"`
	Holder       string `json:"holder"`
	Card         string `json:"card"`
	AllocationID string `json:"allocationId"`
}

type initChipolataLog struct {
	ID    string `json:"id"`
	Bytes *int   `json:"bytes"`
}

type initChipolataPass struct {
	Key          string `json:"key"`
	Result       string `json:"result"`
	Holder       string `json:"holder"`
	Card         string `json:"card"`
	AllocationID string `json:"allocationId"`
	Commit       string `json:"commit"`
	Check        string `json:"check"`
	Fails        *int   `json:"fails"`
	Status       *int   `json:"status"`
	Log          struct {
		SessionID string `json:"sessionId"`
		initChipolataLog
	} `json:"log"`
}

func initChipolataJSON(data []byte, dst any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		return err
	}
	if err := decoder.Decode(new(json.RawMessage)); err != io.EOF {
		return errors.New("expected exactly one JSON record")
	}
	return nil
}

func initChipolataDirs(root *os.Root, name string) error {
	for at := ""; name != ""; {
		var part string
		part, name, _ = strings.Cut(name, string(os.PathSeparator))
		at = filepath.Join(at, part)
		st, err := root.Lstat(at)
		if err != nil {
			return err
		}
		if !st.IsDir() {
			return fmt.Errorf("%s must be a real directory", at)
		}
	}
	return nil
}

func initChipolataNoPass(root *os.Root, slice string) error {
	if !initStationName.MatchString(slice) {
		return errors.New("invalid Chipolata station name")
	}
	if err := initChipolataDirs(root, initChipolataEvents); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	name := filepath.Join(initChipolataEvents, slice+".json")
	if _, err := root.Lstat(name); !errors.Is(err, os.ErrNotExist) {
		if err != nil {
			return err
		}
		return fmt.Errorf("a pass already occupies %s; reconcile the existing hand-in before relaunching", name)
	}
	return nil
}

// Match compact JSON.stringify, including literal HTML and line separators.
func initChipolataCheckHash(base, source string) string {
	var encoded bytes.Buffer
	enc := json.NewEncoder(&encoded)
	enc.SetEscapeHTML(false)
	_ = enc.Encode([]string{filepath.Join(base, "libexec", "bun"), "--config=/dev/null", "--no-install", "--no-env-file", "-e", source})
	data := bytes.TrimSuffix(encoded.Bytes(), []byte{'\n'})
	hash := sha256.New()
	start := 0
	for i := 0; i+1 < len(data); i++ {
		if data[i] != '\\' {
			continue
		}
		if end := i + 6; end <= len(data) {
			if code := string(data[i:end]); code == `\u2028` || code == `\u2029` {
				_, _ = hash.Write(data[start:i])
				_, _ = hash.Write([]byte{0xe2, 0x80, 0xa8 + data[end-1] - '8'})
				start, i = end, end-1
				continue
			}
		}
		i++ // An escaped backslash cannot start a separator escape.
	}
	_, _ = hash.Write(data[start:])
	return fmt.Sprintf("%x", hash.Sum(nil))
}

func initChipolataPrivate(st os.FileInfo, owner uint32) bool {
	return st.Sys().(*syscall.Stat_t).Uid == owner && st.Mode().Perm()&0077 == 0
}

func initChipolataEvidenceFile(root *os.Root, name string, owner uint32) (*os.File, error) {
	f, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err == nil && st.Mode().IsRegular() && initChipolataPrivate(st, owner) && st.Sys().(*syscall.Stat_t).Nlink == 1 {
		return f, nil
	}
	f.Close()
	return nil, fmt.Errorf("%s must be a private regular evidence file", name)
}

func initChipolataVerifyLog(root *os.Root, owner uint32, session string, ref initChipolataLog) error {
	folder := session + ".logs"
	st, err := root.Lstat(folder)
	if err != nil || !st.IsDir() || !initChipolataPrivate(st, owner) {
		return errors.New("hand-in log directory must be private")
	}
	f, err := initChipolataEvidenceFile(root, filepath.Join(folder, ref.ID+".json"), owner)
	if err != nil {
		return err
	}
	defer f.Close()
	const maxSize = initChipolataLogLimit*6 + 28
	data, err := io.ReadAll(io.LimitReader(f, maxSize+1))
	var log struct {
		Stdout *string `json:"stdout"`
		Stderr *string `json:"stderr"`
	}
	if err != nil || len(data) > maxSize || initChipolataJSON(data, &log) != nil ||
		log.Stdout == nil || log.Stderr == nil || len(*log.Stdout)+len(*log.Stderr) != *ref.Bytes {
		return errors.New("hand-in log does not match the pass")
	}
	return nil
}

func initChipolataVerifyJournal(root *os.Root, owner uint32, c initCheckout, record initChipolataCompletion, want initChipolataAssignment, pass initChipolataPass) error {
	f, err := initChipolataEvidenceFile(root, record.SessionID+".jsonl", owner)
	if err != nil {
		return err
	}
	defer f.Close()
	const maxJournal = 32 << 20
	st, err := f.Stat()
	if err != nil || st.Size() > maxJournal {
		return errors.New("hand-in journal exceeds its size limit or is unreadable")
	}
	bounded := &io.LimitedReader{R: f, N: maxJournal + 1}
	scan := bufio.NewScanner(bounded)
	scan.Buffer(make([]byte, 4096), (64<<10)+1)
	// Require a newline on the last record too; a partial append is not a hand-in.
	scan.Split(func(data []byte, atEOF bool) (int, []byte, error) {
		if atEOF && len(data) != 0 && bytes.IndexByte(data, '\n') < 0 {
			return 0, nil, io.ErrUnexpectedEOF
		}
		return bufio.ScanLines(data, atEOF)
	})
	var seq int
	var finalisation string
	var plated, finalised, terminated bool
	bad := errors.New("hand-in journal does not match the pass")
	for scan.Scan() {
		var event struct {
			Version                                 int
			Seq                                     int
			SessionID                               string
			Type, Workspace, Commit, Name, ID, Path string
			Assignment                              initChipolataAssignment
			// Check tool records have numeric status; only finalisation and
			// termination use the completed status string checked below.
			Status   json.RawMessage
			Evidence struct {
				Check  string
				Status *int
				Log    initChipolataLog
			}
		}
		seq++
		if json.Unmarshal(scan.Bytes(), &event) != nil || event.Version != 1 || event.Seq != seq ||
			event.SessionID != record.SessionID || terminated || (seq == 1) != (event.Type == "ready") {
			return bad
		}
		switch event.Type {
		case "ready":
			if event.Workspace != c.Worktree || event.Assignment != want {
				return bad
			}
		case "mutation-start":
			if event.Name == "station-finalize" {
				if finalisation != "" || event.Path != want.Slice || !initAllocationID.MatchString(event.ID) {
					return bad
				}
				finalisation = event.ID
			}
		case "plate_ready":
			e := event.Evidence
			if plated || finalisation == "" || finalised || event.Assignment != want || event.Commit != record.Commit ||
				e.Check != pass.Check || e.Status == nil || *e.Status != 0 || e.Log.ID != pass.Log.ID ||
				e.Log.Bytes == nil || *e.Log.Bytes != *pass.Log.Bytes {
				return bad
			}
			plated = true
		case "mutation-end":
			if finalisation != "" && event.ID == finalisation {
				if !plated || finalised || string(event.Status) != `"completed"` {
					return bad
				}
				finalised = true
			}
		case "termination":
			if !finalised || string(event.Status) != `"completed"` {
				return bad
			}
			terminated = true
		}
	}
	if err := scan.Err(); err != nil {
		return err
	}
	if !terminated || bounded.N == 0 {
		return bad
	}
	return nil
}

func initChipolataVerifyHandIn(checkout *os.Root, c initCheckout, host initHost, base string, input initChipolataRequest, record initChipolataCompletion) error {
	if err := initChipolataDirs(checkout, initChipolataEvents); err != nil {
		return err
	}
	f, err := initChipolataEvidenceFile(checkout, filepath.Join(initChipolataEvents, input.Slice+".json"), host.Owner)
	if err != nil {
		return err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, (128<<10)+1))
	if err != nil || len(data) > 128<<10 {
		return errors.New("hand-in pass exceeds its size limit or is unreadable")
	}
	var pass initChipolataPass
	if initChipolataJSON(data, &pass) != nil || pass.Key != input.Slice || pass.Result != "pass" ||
		pass.Holder != input.Holder || pass.Card != input.Card || pass.AllocationID != input.AllocationID ||
		pass.Commit != record.Commit || pass.Check != initChipolataCheckHash(base, input.Check) ||
		pass.Status == nil || *pass.Status != 0 || pass.Fails == nil || *pass.Fails != 0 ||
		pass.Log.SessionID != record.SessionID || !initAllocationID.MatchString(pass.Log.ID) ||
		pass.Log.Bytes == nil || *pass.Log.Bytes < 0 || *pass.Log.Bytes > initChipolataLogLimit {
		return errors.New("pass does not match the assigned hand-in")
	}
	name := filepath.Join(host.Home, ".chipolata-sessions")
	st, err := os.Lstat(name)
	if err != nil || !st.IsDir() || !initChipolataPrivate(st, host.Owner) {
		return errors.New("hand-in journal directory must be private")
	}
	private, err := os.OpenRoot(name)
	if err != nil {
		return err
	}
	defer private.Close()
	want := initChipolataAssignment{input.Slice, input.Holder, input.Card, input.AllocationID}
	if err := initChipolataVerifyJournal(private, host.Owner, c, record, want, pass); err != nil {
		return err
	}
	return initChipolataVerifyLog(private, host.Owner, record.SessionID, pass.Log.initChipolataLog)
}

func initRetireChipolata(ctx context.Context, c initCheckout, checkout *os.Root, host initHost, base string, lease initLease, input initChipolataRequest, record initChipolataCompletion, current func() bool, childErr error, managed *initManagedHandIn) (retErr error) {
	// The caller still holds the checkout lock from the finalisation acknowledgement.
	// The exclusive creation protocol is shared with the station CLI and native host.
	unreleased := func(err error) error { return fmt.Errorf("Handed in; release unconfirmed: %w", err) }
	git, lockErr := initBoundGit(c)
	if lockErr == nil {
		defer git.Close()
		lockName := "jstack-station-" + input.Slice + ".lock"
		lock, err := git.OpenFile(lockName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		lockErr = err
		if err == nil {
			defer func() {
				if err := git.Remove(lockName); retErr == nil && err != nil {
					retErr = unreleased(err)
				}
			}()
			_, writeErr := fmt.Fprintln(lock, os.Getpid())
			lockErr = errors.Join(writeErr, lock.Close())
		}
	}
	if err := initChipolataVerifyHandIn(checkout, c, host, base, input, record); err != nil {
		return initChipolataUnresolved(host, input, record.SessionID, err)
	}
	if err := errors.Join(lockErr, ctx.Err(), childErr); err != nil {
		return unreleased(err)
	}
	identity, err := initIdentity(c.Worktree)
	if err != nil || identity != c {
		return unreleased(errors.New("station registration changed"))
	}
	ref, err := initLaunchGit(ctx, c, "symbolic-ref", "--quiet", "HEAD").Output()
	if err != nil || string(ref) != "refs/heads/slice/"+input.Slice+"\n" {
		return unreleased(errors.New("station branch changed"))
	}
	head, err := initLaunchGit(ctx, c, "rev-parse", "--verify", "HEAD^{commit}").Output()
	if err != nil || strings.TrimSpace(string(head)) != record.Commit {
		return unreleased(errors.New("station HEAD does not match the handed-in commit"))
	}
	if !current() || ctx.Err() != nil {
		return unreleased(errors.New("approval or assignment changed"))
	}
	leaseFile := filepath.Join("worktrees", input.Slice, "jstack-lease.json")
	fields, history, err := initChipolataLeaseSnapshot(git, leaseFile, lease)
	if err != nil {
		return unreleased(err)
	}
	if managed != nil {
		if _, err := initSealManagedCandidate(ctx, c, host, *managed, base, lease, input, record, history); err != nil {
			return unreleased(fmt.Errorf("seal managed candidate: %w", err))
		}
		if !current() || ctx.Err() != nil {
			return unreleased(errors.New("approval or assignment changed after candidate seal"))
		}
		if err := managed.validate(ctx, c, base, lease, input); err != nil {
			return unreleased(err)
		}
		freshFields, freshHistory, err := initChipolataLeaseSnapshot(git, leaseFile, lease)
		if err != nil || !slices.Equal(history, freshHistory) {
			return unreleased(errors.New("allocation holder history changed after candidate seal"))
		}
		fields = freshFields
	}
	if err := initChipolataClearHolder(git, leaseFile, fields); err != nil {
		return unreleased(err)
	}
	return nil
}

func initChipolataLeaseSnapshot(checkout *os.Root, leaseFile string, lease initLease) (map[string]json.RawMessage, []string, error) {
	data, err := initReadSmall(checkout, leaseFile)
	if err != nil {
		return nil, nil, err
	}
	var exact initLease
	var fields map[string]json.RawMessage
	var history []string
	if json.Unmarshal(data, &exact) != nil || exact != lease || json.Unmarshal(data, &fields) != nil ||
		json.Unmarshal(fields["history"], &history) != nil || !slices.Contains(history, lease.Holder) {
		return nil, nil, errors.New("station lease or its holder history changed")
	}
	return fields, history, nil
}

func initChipolataClearHolder(checkout *os.Root, leaseFile string, fields map[string]json.RawMessage) error {
	fields["holder"] = json.RawMessage("null")
	parent := filepath.Dir(leaseFile)
	dir, err := checkout.Open(parent)
	if err != nil {
		return err
	}
	defer dir.Close()
	tmp := filepath.Join(parent, ".jstack-lease-"+rand.Text())
	f, err := checkout.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer checkout.Remove(tmp)
	writeErr := json.NewEncoder(f).Encode(fields)
	if err := errors.Join(writeErr, f.Sync(), f.Close()); err != nil {
		return err
	}
	if err := checkout.Rename(tmp, leaseFile); err != nil {
		return err
	}
	return dir.Sync()
}
