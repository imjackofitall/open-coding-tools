package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

var projectName = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
var runID = regexp.MustCompile(`^[0-9a-f]{64}$`)

type request struct {
	Project   string `json:"project"`
	Role      string `json:"role"`
	Operation string `json:"operation"`
	Input     string `json:"input"`
}

func (r request) id() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(r.Project+"\x00"+r.Role+"\x00"+r.Operation)))
}

type registration struct {
	Generation    string                `json:"generation"`
	Directory     string                `json:"directory"`
	DirectoryID   string                `json:"directoryIdentity"`
	Command       []string              `json:"command"`
	ExecutableSHA string                `json:"executableSHA256"`
	Revoked       bool                  `json:"revoked,omitempty"`
	Planning      *planningRegistration `json:"planning,omitempty"`
}

type run struct {
	ID        string           `json:"id"`
	Request   request          `json:"request"`
	Grant     string           `json:"registrationGeneration"`
	Phase     string           `json:"phase"`
	ClaimBoot string           `json:"claimBoot,omitempty"`
	Stop      bool             `json:"stopRequested"`
	Anchor    *processIdentity `json:"anchor,omitempty"`
	Broker    *processIdentity `json:"broker,omitempty"`
	Code      *int             `json:"exitCode,omitempty"`
	Signal    int              `json:"exitSignal,omitempty"`
	Evidence  string           `json:"evidence,omitempty"`
}

func (r run) terminal() bool {
	return r.Phase == "not-started" || r.Phase == "exited" || r.Phase == "retired"
}

func (r *run) refuse(reason string) {
	r.Phase, r.Evidence = "not-started", reason
}

type store struct {
	root string
	boot string
}

func canonical(path string) (os.FileInfo, error) {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil || !filepath.IsAbs(path) || filepath.Clean(path) != path || resolved != path {
		return nil, fmt.Errorf("use a canonical absolute path: %s", path)
	}
	return os.Stat(path)
}

func trustedDirectories(path string, owner int) error {
	for p := path; ; p = filepath.Dir(p) {
		fi, err := os.Lstat(p)
		if err != nil {
			return err
		}
		uid := int(fi.Sys().(*syscall.Stat_t).Uid)
		sticky := uid == 0 && fi.Mode()&os.ModeSticky != 0 && (p == "/private/tmp" || p == "/private/var/tmp")
		if !fi.IsDir() || (uid != 0 && uid != owner) || (fi.Mode().Perm()&0022 != 0 && !sticky) || !trustedACL(p) || !localFilesystem(p) {
			return fmt.Errorf("%s is not a protected host directory", p)
		}
		if p == "/" {
			return nil
		}
	}
}

func protectedExecutable(path string, owner int) bool {
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() || fi.Mode().Perm()&0022 != 0 || !trustedACL(path) {
		return false
	}
	uid := int(fi.Sys().(*syscall.Stat_t).Uid)
	return (uid == 0 || uid == owner) && localFilesystem(path) && trustedDirectories(filepath.Dir(path), owner) == nil
}

func systemProgram(path string) bool {
	dir := filepath.Dir(path)
	return (dir == "/bin" || dir == "/usr/bin") && systemVolume(path) && protectedExecutable(path, 0)
}

func openStore(root string) (store, error) {
	fi, err := canonical(root)
	if err != nil {
		return store{}, err
	}
	if !fi.IsDir() || fi.Mode().Perm() != 0700 || int(fi.Sys().(*syscall.Stat_t).Uid) != os.Geteuid() {
		return store{}, fmt.Errorf("%s must be an owner-controlled 0700 state directory", root)
	}
	if err := trustedDirectories(root, os.Geteuid()); err != nil {
		return store{}, err
	}
	boot, err := bootIdentity()
	return store{root, boot}, err
}

func (s store) lock() (*os.File, error) {
	f, err := os.Open(s.root)
	if err != nil {
		return nil, err
	}
	for {
		err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX)
		if err != syscall.EINTR {
			break
		}
	}
	if err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func readRecord[T any](s store, name string) (T, error) {
	var record T
	data, err := os.ReadFile(filepath.Join(s.root, name))
	if err != nil {
		return record, err
	}
	if err := json.Unmarshal(data, &record); err != nil {
		return record, fmt.Errorf("read %s: %w", name, err)
	}
	return record, nil
}

func (s store) save(name string, record any) error {
	dir, err := os.Open(s.root)
	if err != nil {
		return err
	}
	defer dir.Close()
	f, err := os.CreateTemp(s.root, ".record-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err := json.NewEncoder(f).Encode(record); err != nil {
		f.Close()
		return err
	}
	if err := errors.Join(f.Sync(), f.Close()); err != nil {
		return err
	}
	if err := os.Rename(f.Name(), filepath.Join(s.root, name)); err != nil {
		return err
	}
	return dir.Sync()
}

func (s store) readRun(id string) (run, error) {
	if !runID.MatchString(id) {
		return run{}, fmt.Errorf("invalid run ID")
	}
	r, err := readRecord[run](s, "run-"+id+".json")
	if err == nil && (r.ID != id || r.Request.id() != id) {
		return run{}, fmt.Errorf("run identity mismatch: %s", id)
	}
	return r, err
}

func (s store) saveRun(r run) error { return s.save("run-"+r.ID+".json", r) }

func (s store) runs() ([]run, error) {
	files, err := os.ReadDir(s.root)
	if err != nil {
		return nil, err
	}
	runs := []run{}
	for _, f := range files {
		if id, ok := strings.CutPrefix(f.Name(), "run-"); ok {
			r, err := s.readRun(strings.TrimSuffix(id, ".json"))
			if err != nil {
				return nil, err
			}
			runs = append(runs, r)
		}
	}
	return runs, nil
}

func validRole(project, role string) error {
	if len(project) > 63 || !projectName.MatchString(project) {
		return fmt.Errorf("use a registered project name")
	}
	switch role {
	case "chipwarden", "chiperus":
		return nil
	case "chipolata":
		return fmt.Errorf("Chipolata needs current jstack admission and allocation; use the foreground cook command")
	default:
		return fmt.Errorf("unregistered role %q", role)
	}
}

func registrationName(project, role string) string { return "grant-" + project + "--" + role + ".json" }

func openDirectory(path string) (*os.File, string, error) {
	if _, err := canonical(path); err != nil {
		return nil, "", err
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, "", err
	}
	fi, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, "", err
	}
	st := fi.Sys().(*syscall.Stat_t)
	return f, fmt.Sprintf("%d:%d:%d:%d", st.Dev, st.Ino, st.Birthtimespec.Sec, st.Birthtimespec.Nsec), nil
}

func openExecutable(path string) (*os.File, error) {
	if _, err := canonical(path); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() || fi.Mode().Perm()&0111 == 0 || fi.Mode()&(os.ModeSetuid|os.ModeSetgid) != 0 {
		f.Close()
		return nil, fmt.Errorf("%s must be a regular, unprivileged executable", path)
	}
	return f, nil
}

func executableSHA(path string, to io.Writer) (string, error) {
	f, err := openExecutable(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if to != nil {
		to = io.MultiWriter(to, h)
	} else {
		to = h
	}
	if _, err := io.Copy(to, f); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

func (s store) register(project, role, cwd, ref string, command []string) (registration, error) {
	if err := validRole(project, role); err != nil {
		return registration{}, err
	}
	dir, id, err := openDirectory(cwd)
	if err != nil {
		return registration{}, err
	}
	dir.Close()
	sha, err := executableSHA(command[0], nil)
	if err != nil {
		return registration{}, err
	}
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return registration{}, err
	}
	g := registration{
		Generation: hex.EncodeToString(token[:]), Directory: cwd, DirectoryID: id, Command: command, ExecutableSHA: sha,
	}
	if ref != "" {
		baseline, gitID, err := readPlanningTip(cwd, ref)
		if err != nil {
			return registration{}, err
		}
		g.Planning = &planningRegistration{Ref: ref, Baseline: baseline, GitID: gitID}
	}
	return g, s.save(registrationName(project, role), g)
}

func (s store) grant(r request) (registration, error) {
	if err := validRole(r.Project, r.Role); err != nil {
		return registration{}, err
	}
	g, err := readRecord[registration](s, registrationName(r.Project, r.Role))
	if err != nil || g.Revoked || g.Generation == "" || len(g.Command) == 0 {
		return registration{}, fmt.Errorf("no current launch registration for %s/%s", r.Project, r.Role)
	}
	return g, nil
}

func (s store) authorise(r run) (registration, error) {
	g, err := s.grant(r.Request)
	if err != nil {
		return registration{}, err
	}
	if g.Generation != r.Grant {
		return registration{}, fmt.Errorf("launch registration changed since admission")
	}
	return g, nil
}

// Requirement: PEN-1 A launch uses the verified executable and working directory
// Replacing either untrusted path after verification cannot change the objects the workload starts with.
// Relied on: PEN-1 TestPEN_1PreparedLaunchUsesPinnedExecutableAndDirectory
// Relied on: PEN-1 TestPEN_1ExecutesOnlyTheReadOnlySystemBinInPlace
func (s store) pinWork(g registration) (*os.File, string, error) {
	dir, id, err := openDirectory(g.Directory)
	if err != nil || id != g.DirectoryID {
		if dir != nil {
			dir.Close()
		}
		return nil, "", fmt.Errorf("registered working directory changed")
	}
	// Darwin platform binaries can lose their execute identity when copied.
	// Only the local, read-only system bin directories may execute in place.
	if systemProgram(g.Command[0]) {
		if sha, err := executableSHA(g.Command[0], nil); err == nil && sha == g.ExecutableSHA {
			return dir, g.Command[0], nil
		}
		dir.Close()
		return nil, "", fmt.Errorf("registered executable changed")
	}
	f, err := os.CreateTemp(s.root, ".exec-")
	if err != nil {
		dir.Close()
		return nil, "", err
	}
	sha, err := executableSHA(g.Command[0], f)
	if err != nil || sha != g.ExecutableSHA {
		err = fmt.Errorf("registered executable changed")
	}
	if err := errors.Join(err, f.Chmod(0500), f.Close()); err != nil {
		dir.Close()
		os.Remove(f.Name())
		return nil, "", err
	}
	return dir, f.Name(), nil
}

func (s store) removeStaged(program string) {
	if filepath.Dir(program) == s.root && strings.HasPrefix(filepath.Base(program), ".exec-") {
		os.Remove(program)
	}
}
