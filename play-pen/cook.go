package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"syscall"
	"time"
)

var cookAllocationID = regexp.MustCompile(`^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

func playPenEnv(terminal bool) []string {
	env := []string{"PATH=/usr/bin:/bin", "LC_ALL=C"}
	if terminal {
		for _, name := range []string{"TERM", "TERM_PROGRAM", "COLORTERM", "REDUCE_MOTION", "NODETERM_NODE_ID"} {
			if value, ok := os.LookupEnv(name); ok {
				env = append(env, name+"="+value)
			}
		}
	}
	return env
}

// Requirement: PEN-8 Broker replacement cannot cross a cook's installed executable fence.
// Relied on: PEN-8 TestPEN_8BrokerFenceSurvivesGuardianExit
func brokerFence(root string) (*os.File, error) {
	if err := trustedDirectories(root, os.Geteuid()); err != nil {
		return nil, err
	}
	dir, _, err := openDirectory(root)
	if err != nil {
		return nil, err
	}
	st, err := dir.Stat()
	if err != nil {
		dir.Close()
		return nil, err
	}
	if st.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) || st.Mode().Perm()&0022 != 0 {
		dir.Close()
		return nil, errors.New("the jstack installation directory must be owned and protected by the login user")
	}
	if err := syscall.Flock(int(dir.Fd()), syscall.LOCK_SH|syscall.LOCK_NB); err != nil {
		dir.Close()
		return nil, fmt.Errorf("cannot lock the jstack installation for a cook: %w", err)
	}
	return dir, nil
}

func installedCookBroker() (string, *os.File, error) {
	account, err := user.Current()
	if err != nil {
		return "", nil, err
	}
	// jstack verifies its own canonical installed identity and loads siblings there.
	// Only this owner-protected installation, never a registered command, runs cooks.
	root := filepath.Join(account.HomeDir, "Library", "Application Support", "jstack")
	fence, err := brokerFence(root)
	if err != nil {
		return "", nil, err
	}
	broker := filepath.Join(root, "bin", "jstack")
	if !protectedExecutable(broker, os.Geteuid()) {
		fence.Close()
		return "", nil, errors.New("install the owner jstack broker before launching a Play Pen cook")
	}
	return broker, fence, nil
}

func cookBrokerCommand(cmd *exec.Cmd, broker string) *exec.Cmd {
	cmd.Dir = filepath.Dir(broker)
	cmd.Env = playPenEnv(true)
	return cmd
}

func checkCookAllocation(broker string, req request) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := cookBrokerCommand(exec.CommandContext(ctx, broker, "__project-allocation", req.Input, req.Project, req.Operation), broker)
	data, err := cmd.Output()
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && len(exit.Stderr) != 0 {
			return fmt.Errorf("installed jstack refused allocation %s: %s", req.Operation, exit.Stderr)
		}
		return fmt.Errorf("verify installed jstack allocation: %w", err)
	}
	var current struct {
		Allocation string `json:"allocation"`
		State      string `json:"state"`
		Station    string `json:"station"`
	}
	if len(data) > 8192 || json.Unmarshal(data, &current) != nil || current.Allocation != req.Operation || current.State != "held" || !filepath.IsAbs(current.Station) {
		return errors.New("installed jstack did not confirm the exact held allocation")
	}
	return nil
}

func (s store) foregroundCook(req request) (any, error) {
	if len(req.Project) > 63 || !projectName.MatchString(req.Project) || !runID.MatchString(req.Input) || !cookAllocationID.MatchString(req.Operation) {
		return nil, errors.New("cook requires an installation ID, registered project and allocation UUID")
	}
	outer, err := foregroundTTY()
	if err != nil {
		return nil, err
	}
	defer outer.Close()
	master, slave, err := openPTY()
	if err != nil {
		return nil, err
	}
	defer master.Close()
	defer slave.Close()
	if err := sizePTY(outer, master); err != nil {
		return nil, err
	}
	r, cmd, err := s.claimCook(req, slave)
	if err != nil {
		return nil, err
	}
	if cmd == nil {
		return cookObservation(s.observe(r))
	}
	// Only the guardian and its work hold the slave after this point.
	slave.Close()
	if err := relayPTY(outer, master); err != nil {
		stop := func() error {
			lock, err := s.lock()
			if err != nil {
				return err
			}
			defer lock.Close()
			current, err := s.readRun(r.ID)
			if err != nil {
				return err
			}
			return s.requestStop(&current)
		}()
		return nil, errors.Join(err, stop, cmd.Process.Release())
	}
	wait := cmd.Wait()
	current, err := s.readRun(r.ID)
	if err != nil {
		return nil, errors.Join(wait, err)
	}
	result, observed := cookObservation(s.observe(current))
	return result, errors.Join(wait, observed)
}

func cookObservation(result observed) (observed, error) {
	switch result.State {
	case "running", "stopping":
		return result, nil
	case "exited":
		if result.Code != nil && *result.Code == 0 {
			return result, nil
		}
	}
	return result, fmt.Errorf("cook %s is %s; inspect Play Pen run and jstack hand-in evidence (%s)", result.ID, result.State, result.Evidence)
}

func (s store) pendingCook(req request) (run, bool, error) {
	id := req.id()
	prior, err := s.readRun(id)
	if errors.Is(err, os.ErrNotExist) {
		return run{ID: id, Request: req, Phase: "admitted"}, true, nil
	}
	if err != nil {
		return prior, false, err
	}
	if prior.Request != req {
		return prior, false, errors.New("allocation already has a different immutable request")
	}
	return prior, prior.Phase == "admitted", nil
}

func (s store) claimCook(req request, slave *os.File) (run, *exec.Cmd, error) {
	r, pending, err := s.pendingCook(req)
	if err != nil || !pending {
		return r, nil, err
	}
	broker, fence, err := installedCookBroker()
	if err != nil {
		return r, nil, err
	}
	defer fence.Close()
	sha, err := executableSHA(broker, nil)
	if err != nil {
		return r, nil, err
	}
	if err := checkCookAllocation(broker, req); err != nil {
		return r, nil, err
	}
	lock, err := s.lock()
	if err != nil {
		return r, nil, err
	}
	defer lock.Close()
	// The read-only jstack call never holds the store lock. Competing claims may win meanwhile.
	r, pending, err = s.pendingCook(req)
	if err != nil || !pending {
		return r, nil, err
	}
	if r.Grant != "" && r.Grant != sha {
		return r, nil, errors.New("installed jstack changed since cook admission")
	}
	r.Grant = sha
	if err := s.saveRun(r); err != nil {
		return r, nil, err
	}
	cmd, err := s.startGuardian(&r, slave)
	if err == nil && cmd == nil {
		err = errors.New(r.Evidence)
	}
	return r, cmd, err
}

func (s store) workCommand(r run) (*exec.Cmd, error) {
	if r.Request.Role == "chipolata" {
		tty, err := foregroundTTY()
		if err != nil {
			return nil, err
		}
		tty.Close()
		broker, fence, err := installedCookBroker()
		if err != nil {
			return nil, err
		}
		if sha, err := executableSHA(broker, nil); err != nil || sha != r.Grant {
			fence.Close()
			return nil, errors.New("installed jstack changed since cook admission")
		}
		// The installed broker rechecks this exact allocation, not the previous status or CWD.
		cmd := cookBrokerCommand(exec.Command(broker, "__project-launch-cook", r.Request.Input, r.Request.Project, r.Request.Operation), broker)
		cmd.Stdin = os.Stdin
		// The broker's fd 3 holds the same lock after the guardian closes its copy.
		cmd.ExtraFiles = []*os.File{fence}
		return cmd, nil
	}
	g, err := s.authorise(r)
	if err != nil {
		return nil, err
	}
	dir, program, err := s.pinWork(g)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	if err := dir.Chdir(); err != nil {
		s.removeStaged(program)
		return nil, errors.New("workload directory unavailable")
	}
	if g.Planning != nil {
		if err := g.checkPlanningWork(r); err != nil {
			s.removeStaged(program)
			return nil, err
		}
	}
	cmd := exec.Command(program, g.Command[1:]...)
	cmd.Args[0] = g.Command[0]
	cmd.Env = append(playPenEnv(false), "PLAY_PEN_RUN="+r.ID, "PLAY_PEN_PROJECT="+r.Request.Project, "PLAY_PEN_INPUT="+r.Request.Input)
	return cmd, nil
}
