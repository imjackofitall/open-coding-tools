package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const usage = `play-pen <command> <owner-state-directory> ...
  register PROJECT ROLE DIRECTORY EXECUTABLE [ARG ...]
  register-planning PROJECT DIRECTORY REF EXECUTABLE [ARG ...]
  observe PROJECT
  revoke PROJECT ROLE
  submit PROJECT ROLE OPERATION INPUT
  cook INSTALLATION PROJECT ALLOCATION_UUID
  reconcile
  status RUN_ID
  stop RUN_ID

Owner host only. Keep state on a private local filesystem outside agent access.
Register trusted Chipwarden or Chiperus launchers that keep all work in their
inherited process group. Registration does not authorise plans writes or cooks.
Pass immutable operation data with INPUT; the launcher receives PLAY_PEN_INPUT.
The foreground cook command consumes an existing exact jstack allocation in a real terminal.
Planning registration records a baseline. Observe and reconcile admit only comparisons
against the current committed revision; they never approve work or launch a cook.`

// Requirement: PEN-2 A prior boot retires an ambiguous claim without replay
// Release its slot without claiming the workload ever started or supplying a fabricated exit.
// Relied on: PEN-2 TestPEN_2PriorBootClaimReleasesSlotWithoutInventingExit
func (s store) retirePriorBoot(r *run) bool {
	switch {
	case r.Phase == "spawn-intent" && r.ClaimBoot != "" && r.ClaimBoot != s.boot:
		r.Phase, r.Evidence = "retired", "boot changed; spawn unconfirmed, no former process remains"
	case r.Phase == "running" && r.Anchor != nil && r.Anchor.Boot != "" && r.Anchor.Boot != s.boot:
		r.Phase, r.Evidence = "exited", "boot changed; exit status unavailable"
	default:
		return false
	}
	return true
}

type observed struct {
	run
	State string `json:"state"`
}

func (s store) observe(r run) observed {
	s.retirePriorBoot(&r)
	v := observed{r, r.Phase}
	switch r.Phase {
	case "spawn-intent":
		v.State, v.Evidence = "unknown", "spawn not corroborated"
	case "retired":
		v.State = "unknown"
	case "running":
		if r.Anchor != nil {
			if found, ok := observeAnchor(s.boot, r.Anchor.PID); ok && found == *r.Anchor {
				if r.Stop {
					v.State = "stopping"
				}
				break
			}
		}
		v.State, v.Evidence = "unknown", "guardian identity not verified"
	}
	return v
}

func busy(r run) bool {
	return r.Request.Role == "chiperus" && r.Phase != "queued" && !r.terminal()
}

func (s store) submit(req request) (run, error) {
	if err := validRole(req.Project, req.Role); err != nil {
		return run{}, err
	}
	if req.Operation == "" || len(req.Operation) > 256 || strings.ContainsRune(req.Operation, 0) || len(req.Input) > 4096 || strings.ContainsRune(req.Input, 0) {
		return run{}, fmt.Errorf("invalid immutable operation or input")
	}
	id := req.id()
	if prior, err := s.readRun(id); err == nil {
		if prior.Request != req {
			return run{}, fmt.Errorf("operation already has a different immutable request")
		}
		return prior, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return run{}, err
	}
	g, err := s.grant(req)
	if err != nil {
		return run{}, err
	}
	r := run{ID: id, Request: req, Grant: g.Generation, Phase: "admitted"}
	if g.Planning != nil && !strings.HasPrefix(req.Operation, planningOperation) {
		return run{}, fmt.Errorf("planning registrations require an observation of the registered ref")
	}
	if req.Role == "chiperus" {
		runs, err := s.runs()
		if err != nil {
			return run{}, err
		}
		for _, other := range runs {
			if other.Request.Project == req.Project && busy(other) {
				r.Phase = "queued"
				break
			}
		}
	}
	return r, s.saveRun(r)
}

func (s store) launchGuardian(r *run) error {
	if _, err := s.authorise(*r); err != nil {
		r.refuse(err.Error())
		return s.saveRun(*r)
	}
	cmd, err := s.startGuardian(r, nil)
	if err != nil || cmd == nil {
		return err
	}
	return cmd.Process.Release()
}

func (s store) startGuardian(r *run, slave *os.File) (*exec.Cmd, error) {
	self, err := os.Executable()
	if err != nil {
		return nil, err
	}
	self, err = filepath.EvalSymlinks(self)
	if err != nil {
		return nil, err
	}
	if !protectedExecutable(self, os.Geteuid()) {
		return nil, fmt.Errorf("guardian executable is not protected: %s", self)
	}
	// The inherited pipe authorises one watcher invocation, not one more workload.
	read, write, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer read.Close()
	_, err = io.WriteString(write, r.ID)
	if err := errors.Join(err, write.Close()); err != nil {
		return nil, err
	}
	cmd := exec.Command(self, "_watch", s.root, r.ID)
	if slave == nil {
		log, err := os.OpenFile(filepath.Join(s.root, "log-"+r.ID), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0600)
		if err != nil {
			return nil, err
		}
		defer log.Close()
		cmd.Stdout, cmd.Stderr = log, log
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	} else {
		attachPTY(cmd, slave)
	}
	cmd.Env = append(playPenEnv(slave != nil), crashEnv()...)
	cmd.ExtraFiles = []*os.File{read}
	r.Phase, r.ClaimBoot = "spawn-intent", s.boot
	if err := s.saveRun(*r); err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		r.refuse("guardian not spawned: " + err.Error())
		return nil, s.saveRun(*r)
	}
	return cmd, nil
}

func (s store) reconcile() ([]observed, error) {
	planningErr := s.observePlanningProjects()
	runs, err := s.runs()
	if err != nil {
		return nil, errors.Join(planningErr, err)
	}
	for i := range runs {
		r := &runs[i]
		if s.retirePriorBoot(r) {
			if err := s.saveRun(*r); err != nil {
				return nil, err
			}
		}
	}
	if err := s.launchReady(runs, ""); err != nil {
		return nil, err
	}
	result := make([]observed, 0, len(runs))
	for _, r := range runs {
		result = append(result, s.observe(r))
	}
	return result, planningErr
}

// Requirement: PEN-5 Corroborated worker exit advances its queued project.
// Relied on: PEN-5 TestPEN_5ExclusiveClaimAndQueuedDispatchAfterExit
func (s store) launchReady(runs []run, project string) error {
	slots := make(map[string]bool)
	for _, r := range runs {
		if (project == "" || project == r.Request.Project) && busy(r) {
			slots[r.Request.Project] = true
		}
	}
	for i := range runs {
		r := &runs[i]
		// Reconciliation cannot supply a foreground terminal for a pending cook.
		if r.Request.Role == "chipolata" || project != "" && (r.Request.Project != project || r.Request.Role != "chiperus") {
			continue
		}
		if r.Phase == "queued" && !slots[r.Request.Project] {
			r.Phase = "admitted"
			if err := s.saveRun(*r); err != nil {
				return err
			}
		}
		if r.Phase == "admitted" {
			if err := s.launchGuardian(r); err != nil {
				return err
			}
			if r.Request.Role == "chiperus" {
				slots[r.Request.Project] = busy(*r)
			}
		}
	}
	return nil
}

func (s store) startWork(id string) (run, *exec.Cmd, error) {
	lock, err := s.lock()
	if err != nil {
		return run{}, nil, err
	}
	defer lock.Close()
	r, err := s.readRun(id)
	if err != nil || r.Phase != "spawn-intent" || r.Anchor != nil || r.ClaimBoot != s.boot {
		return r, nil, fmt.Errorf("watcher has no fresh spawn claim for %s", id)
	}
	anchor, ok := observeAnchor(s.boot, os.Getpid())
	if !ok {
		return r, nil, fmt.Errorf("watcher is not a verified Darwin session leader")
	}
	if r.Stop {
		r.refuse("stopped before workload spawn")
		return r, nil, s.saveRun(r)
	}
	cmd, err := s.workCommand(r)
	if err != nil {
		r.refuse(err.Error())
		return r, nil, s.saveRun(r)
	}
	for _, file := range cmd.ExtraFiles {
		defer file.Close() // Close the local copy without unlocking the broker's inherited descriptor.
	}
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Start(); err != nil {
		s.removeStaged(cmd.Path)
		r.refuse("workload not spawned: " + err.Error())
		return r, nil, s.saveRun(r)
	}
	// The workload is alive but its identity is not yet saved: the ambiguous spawn a crash can leave.
	crashPoint("workload-started")
	if r.Request.Role == "chipolata" {
		r.Broker = observeBroker(anchor, cmd.Process.Pid)
	}
	r.Phase, r.Anchor, r.Evidence = "running", &anchor, "Darwin session leader corroborated"
	return r, cmd, s.saveRun(r)
}

func (s store) watch(id string) error {
	pipe := os.NewFile(3, "launch claim")
	var claim [64]byte
	_, err := io.ReadFull(pipe, claim[:])
	pipe.Close()
	if err != nil || string(claim[:]) != id {
		return fmt.Errorf("watcher requires an inherited spawn claim")
	}
	// Keep the anchor until the entire group exits, including on terminal hangup.
	term := make(chan os.Signal, 3)
	signal.Notify(term, syscall.SIGTERM, syscall.SIGHUP, os.Interrupt)
	defer signal.Stop(term)
	r, cmd, err := s.startWork(id)
	if cmd == nil {
		return err
	}
	return s.waitWorker(r, cmd, err, term)
}

func (s store) currentWorker(r run) (run, error) {
	current, err := s.readRun(r.ID)
	if err != nil || current.Phase != "running" || current.Anchor == nil || r.Anchor == nil || *current.Anchor != *r.Anchor {
		return current, errors.Join(errors.New("durable identity no longer matches watcher"), err)
	}
	return current, nil
}

func (s store) persistWorkerStop(r run) error {
	lock, err := s.lock()
	if err != nil {
		return err
	}
	defer lock.Close()
	current, err := s.currentWorker(r)
	if err != nil {
		return err
	}
	return s.requestStop(&current)
}

// Requirement: PEN-7 The guardian stops and reaps its own group on hangup or uncertain persistence.
// Relied on: PEN-7 TestPEN_7PTYHangupStopsAndReaps
// Relied on: PEN-7 TestPEN_7FailedRunningWriteKeepsGuardianUntilReaped
func (s store) waitWorker(r run, cmd *exec.Cmd, failure error, term <-chan os.Signal) error {
	defer s.removeStaged(cmd.Path)
	wait := make(chan *os.ProcessState, 1)
	go func() {
		_ = cmd.Wait()
		wait <- cmd.ProcessState
	}()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	var child *os.ProcessState
	stopped := false
	stop := func(err error) {
		// Only the current session leader signals its own group, never a recovered PID.
		stopped = true
		failure = errors.Join(err, syscall.Kill(0, syscall.SIGTERM))
	}
	if failure != nil {
		stop(failure)
	}
	for {
		select {
		case child = <-wait:
		case <-term:
			if !stopped {
				stop(s.persistWorkerStop(r))
			}
		case <-tick.C:
		}
		if child != nil && aloneInGroup() {
			if failure != nil {
				return failure
			}
			return s.recordExit(r, child)
		}
		if !stopped {
			current, err := s.currentWorker(r)
			if err != nil || current.Stop {
				stop(err)
			}
		}
	}
}

func (s store) recordExit(r run, child *os.ProcessState) error {
	lock, err := s.lock()
	if err != nil {
		return err
	}
	defer lock.Close()
	current, err := s.currentWorker(r)
	if err != nil {
		return err
	}
	ws := child.Sys().(syscall.WaitStatus)
	if ws.Signaled() {
		current.Signal = int(ws.Signal())
	} else {
		code := ws.ExitStatus()
		current.Code = &code
	}
	// Wait proves the broker exited, not that Chipolata's separate process groups drained.
	current.Broker = r.Broker
	current.Phase, current.Evidence = "exited", "workload reaped and only guardian remained in its group"
	if err := s.saveRun(current); err != nil || current.Request.Role != "chiperus" {
		return err
	}
	runs, err := s.runs()
	if err != nil {
		return err
	}
	return s.launchReady(runs, current.Request.Project)
}

func (s store) requestStop(r *run) error {
	if r.terminal() || r.Stop {
		return nil
	}
	r.Stop = true
	if r.Phase == "queued" || r.Phase == "admitted" {
		r.refuse("stopped before spawn claim")
	}
	return s.saveRun(*r)
}

func call(args []string) (any, error) {
	if len(args) < 2 {
		return nil, errors.New(usage)
	}
	cmd, root := args[0], args[1]
	a := args[2:]
	s, err := openStore(root)
	if err != nil {
		return nil, err
	}
	if cmd == "_watch" && len(a) == 1 {
		return nil, s.watch(a[0])
	}
	if cmd == "cook" && len(a) == 3 {
		return s.foregroundCook(request{Project: a[1], Role: "chipolata", Operation: a[2], Input: a[0]})
	}
	lock, err := s.lock()
	if err != nil {
		return nil, err
	}
	defer lock.Close()
	switch {
	case cmd == "register" && len(a) >= 4:
		return s.register(a[0], a[1], a[2], "", a[3:])
	case cmd == "register-planning" && len(a) >= 4 && a[2] != "":
		return s.register(a[0], "chiperus", a[1], a[2], a[3:])
	case cmd == "observe" && len(a) == 1:
		g, err := s.grant(request{Project: a[0], Role: "chiperus"})
		if err != nil {
			return nil, err
		}
		if g.Planning == nil {
			return nil, fmt.Errorf("no registered planning ref for %s", a[0])
		}
		return s.queuePlanning(a[0], g)
	case cmd == "revoke" && len(a) == 2:
		g, err := s.grant(request{Project: a[0], Role: a[1]})
		if err != nil {
			return nil, err
		}
		g.Revoked = true
		return g, s.save(registrationName(a[0], a[1]), g)
	case cmd == "submit" && len(a) == 4:
		if strings.HasPrefix(a[2], planningOperation) {
			return nil, errors.New("planning observations must use the registered ref")
		}
		r, err := s.submit(request{a[0], a[1], a[2], a[3]})
		return s.observe(r), err
	case cmd == "reconcile" && len(a) == 0:
		return s.reconcile()
	case (cmd == "status" || cmd == "stop") && len(a) == 1:
		r, err := s.readRun(a[0])
		if err != nil {
			return nil, err
		}
		if cmd == "stop" {
			if err := s.requestStop(&r); err != nil {
				return nil, err
			}
		}
		return s.observe(r), nil
	default:
		return nil, errors.New(usage)
	}
}

func main() {
	v, err := call(os.Args[1:])
	if err == nil && v != nil {
		err = json.NewEncoder(os.Stdout).Encode(v)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "play-pen:", err)
		os.Exit(1)
	}
}
