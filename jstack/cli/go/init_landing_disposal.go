package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const initLandingVMPending = "pending.json"

type initLandingVMStoreID struct{ Device, Inode uint64 }

type initLandingVMIntent struct {
	Checkout  initCheckout         `json:"checkout"`
	Binding   initLandingBinding   `json:"binding"`
	Toolchain initLandingToolchain `json:"toolchain"`
	Store     initLandingVMStoreID `json:"store"`
	Phase     string               `json:"phase"`
}

type initLandingVMJournal struct {
	root       *os.Root
	lock       *os.File
	store      *os.Root
	checkout   initCheckout
	project    string
	scope      string
	storeID    initLandingVMStoreID
	tools      initLandingToolchain
	command    func(context.Context, ...string) *exec.Cmd
	diagnostic io.Writer
}

func initLandingVMIdentity(fi os.FileInfo) initLandingVMStoreID {
	st := fi.Sys().(*syscall.Stat_t)
	return initLandingVMStoreID{uint64(st.Dev), st.Ino}
}

func initOpenLandingVMJournal(c initCheckout, host initHost, store, project string, tools initLandingToolchain,
	command func(context.Context, ...string) *exec.Cmd, diagnostic io.Writer,
) (*initLandingVMJournal, error) {
	if c.Root == "" || c.Root != c.Worktree || !initLandingProject.MatchString(project) || !tools.approvedPins() {
		return nil, errors.New("disposable VM requires an exact registered checkout, project and toolchain")
	}
	if err := host.local(host.Grants, true); err != nil {
		return nil, err
	}
	for _, root := range []string{c.Root, c.Common} {
		for _, path := range []string{host.Grants, store} {
			if path == root || strings.HasPrefix(path, root+string(filepath.Separator)) {
				return nil, errors.New("VM state must stay outside the code checkout")
			}
		}
	}
	if err := host.local(store, true); err != nil {
		return nil, fmt.Errorf("provision the pinned macOS landing image in %s: %w", store, err)
	}
	state, err := os.OpenRoot(store)
	if err != nil {
		return nil, err
	}
	keep := false
	defer func() {
		if !keep {
			state.Close()
		}
	}()
	fi, err := state.Stat(".")
	if err != nil {
		return nil, err
	}
	id, _ := json.Marshal(c)
	scope := fmt.Sprintf("%x", sha256.Sum256(append(append(id, 0), project...)))
	parent, err := os.OpenRoot(host.Grants)
	if err != nil {
		return nil, err
	}
	defer parent.Close()
	dir := "landing-vm-" + scope
	if err := parent.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	if err := initSyncLandingRefsJournal(parent); err != nil {
		return nil, err
	}
	if info, err := parent.Lstat(dir); err != nil || !info.IsDir() || !initChipolataPrivate(info, host.Owner) {
		return nil, errors.New("disposable VM journal is not private host state")
	}
	root, err := parent.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	lock, err := initLandingVMLock(root, ".")
	if err != nil {
		root.Close()
		return nil, fmt.Errorf("disposable VM journal is busy: %w", err)
	}
	keep = true
	return &initLandingVMJournal{root, lock, state, c, project, scope, initLandingVMIdentity(fi), tools, command, diagnostic}, nil
}

func initLandingVMLock(root *os.Root, name string) (*os.File, error) {
	var f *os.File
	var err error
	if name == "." {
		f, err = root.Open(name)
	} else {
		f, err = root.OpenFile(name, os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0600)
	}
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func (j *initLandingVMJournal) close() {
	j.lock.Close()
	j.root.Close()
	j.store.Close()
}

func (j *initLandingVMJournal) name(intent initLandingVMIntent) string {
	return "land-" + j.scope[:16] + "-" + intent.Binding.Nonce
}

func (j *initLandingVMJournal) load() (initLandingVMIntent, error) {
	var intent initLandingVMIntent
	data, err := initReadSmall(j.root, initLandingVMPending)
	if err != nil {
		return intent, err
	}
	if initChipolataJSON(data, &intent) != nil || intent.Checkout != j.checkout || intent.Binding.Project != j.project ||
		!initManagedRunNonce.MatchString(intent.Binding.Nonce) || !intent.Toolchain.approvedPins() || intent.Store != j.storeID ||
		intent.Toolchain.Tart != j.tools.Tart || (intent.Phase != "clone" && intent.Phase != "boot" && intent.Phase != "dispose") {
		return initLandingVMIntent{}, errors.New("retained VM intent does not match the registered scope, store or Tart build")
	}
	return intent, nil
}

func (j *initLandingVMJournal) save(intent initLandingVMIntent) error {
	name := ".pending-" + rand.Text()
	file, err := j.root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer j.root.Remove(name)
	if err := errors.Join(json.NewEncoder(file).Encode(intent), file.Sync(), file.Close()); err != nil {
		return err
	}
	if err := j.root.Rename(name, initLandingVMPending); err != nil {
		return err
	}
	return initSyncLandingRefsJournal(j.root)
}

func (j *initLandingVMJournal) present(name string) (bool, error) {
	fi, err := os.Lstat(j.store.Name())
	if err != nil || !fi.IsDir() || initLandingVMIdentity(fi) != j.storeID {
		return false, errors.New("provisioned Tart store moved")
	}
	if fi, err := j.store.Lstat("vms"); errors.Is(err, os.ErrNotExist) {
		return false, nil
	} else if err != nil || !fi.IsDir() || fi.Mode().Perm()&0022 != 0 {
		return false, errors.New("Tart local VM storage is not a protected directory")
	}
	// Tart list omits incomplete VMs. Check this exact local entry even after
	// an interrupted clone; never infer absence from a failed Tart command.
	fi, err = j.store.Lstat(filepath.Join("vms", name))
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil || !fi.IsDir() || fi.Mode().Perm()&0022 != 0 {
		return false, errors.New("owned Tart VM has an unconfirmed local storage entry")
	}
	return true, nil
}

func (j *initLandingVMJournal) claim(binding initLandingBinding) (initLandingVMIntent, error) {
	intent := initLandingVMIntent{j.checkout, binding, j.tools, j.storeID, "clone"}
	if binding.Project != j.project || !initManagedRunNonce.MatchString(binding.Nonce) {
		return intent, errors.New("cannot reserve a VM without an exact run identity")
	}
	if _, err := j.root.Lstat(initLandingVMPending); !errors.Is(err, os.ErrNotExist) {
		return intent, errors.New("recover the retained VM intent before reserving a new run")
	}
	if _, err := j.root.Lstat("disposed-" + binding.Nonce + ".json"); !errors.Is(err, os.ErrNotExist) {
		return intent, errors.New("cannot reuse a disposed VM identity")
	}
	if found, err := j.present(j.name(intent)); err != nil || found {
		return intent, errors.Join(errors.New("refusing to replace an unowned VM"), err)
	}
	return intent, j.save(intent)
}

// Hold an open-file lock in the mutating Tart child as well as the broker.
// A dead broker cannot make a still-running clone or boot appear absent.
func (j *initLandingVMJournal) start(cmd *exec.Cmd) error {
	guard, err := initLandingVMLock(j.root, "worker.lock")
	if err != nil {
		return err
	}
	defer guard.Close()
	cmd.ExtraFiles = append(cmd.ExtraFiles, guard)
	return cmd.Start()
}

func (j *initLandingVMJournal) vmState(ctx context.Context, name string) (string, error) {
	cmd := j.command(ctx, "get", "--format", "json", name)
	var body bytes.Buffer
	cmd.Stdout, cmd.Stderr = &initPatchSink{w: &body, left: 16 << 10}, j.diagnostic
	if err := cmd.Run(); err != nil {
		return "", err
	}
	var info struct{ State string }
	if err := json.Unmarshal(body.Bytes(), &info); err != nil || (info.State != "running" && info.State != "stopped" && info.State != "suspended") {
		return "", errors.New("Tart did not confirm the VM state")
	}
	return info.State, nil
}

func (j *initLandingVMJournal) recover(ctx context.Context) (retErr error) {
	intent, err := j.load()
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	defer func() {
		if retErr != nil {
			retErr = errors.Join(errInitLandingDisposal, retErr)
		}
	}()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	name := j.name(intent)
	guard, err := initLandingVMLock(j.root, "worker.lock")
	if err != nil {
		if !errors.Is(err, syscall.EWOULDBLOCK) || intent.Phase != "boot" {
			return fmt.Errorf("owned VM operation still active: %w", err)
		}
		if present, err := j.present(name); err != nil || !present {
			return errors.Join(errors.New("owned VM startup has no corroborated storage"), err)
		}
		state, err := j.vmState(ctx, name)
		if err != nil || state != "running" {
			return errors.Join(errors.New("owned VM startup is not yet corroborated"), err)
		}
		// Stop by Tart's exact local identity, never by a recovered numeric PID.
		stop := j.command(ctx, "stop", "--timeout", "2", name)
		stop.ExtraFiles = []*os.File{j.lock}
		stop.Stderr = j.diagnostic
		if err := stop.Run(); err != nil {
			return fmt.Errorf("stop the recorded VM %s: %w", name, err)
		}
		for {
			guard, err = initLandingVMLock(j.root, "worker.lock")
			if !errors.Is(err, syscall.EWOULDBLOCK) {
				break
			}
			select {
			case <-ctx.Done():
				return fmt.Errorf("wait for recorded VM %s: %w", name, ctx.Err())
			case <-time.After(25 * time.Millisecond):
			}
		}
		if err != nil {
			return err
		}
	}
	defer guard.Close()
	present, err := j.present(name)
	if err != nil {
		return err
	}
	if present {
		intent.Phase = "dispose"
		if err := j.save(intent); err != nil {
			return err
		}
		remove := j.command(ctx, "delete", name)
		remove.ExtraFiles = []*os.File{guard}
		remove.Stderr = j.diagnostic
		if err := remove.Run(); err != nil {
			return fmt.Errorf("discard the recorded VM %s: %w", name, err)
		}
		if present, err := j.present(name); err != nil || present {
			return errors.Join(errors.New("Tart did not prove the recorded VM is absent"), err)
		}
	}
	if err := j.root.Rename(initLandingVMPending, "disposed-"+intent.Binding.Nonce+".json"); err != nil {
		return err
	}
	return initSyncLandingRefsJournal(j.root)
}
