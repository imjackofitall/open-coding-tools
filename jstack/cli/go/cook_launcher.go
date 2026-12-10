package main

// jstack's launcher, `jstack __launch-cook ROOT ALLOCATION`, run by the pane host in the cook's pane
// (specifications/jstack/architecture.md, "Allocations", steps 3 to 6). It starts the launch's process group behind a
// watcher at its latch, records the process identity, opens the latch, starts Chipolata with descriptors 0 to 6, and
// holds the other ends of the cook's channels: the card channel on 5 and 6, and the hand-in pair on 3 and 4. It takes
// the card at the cook's ready, runs the slice's check once at the base, answers go, decides the finalise, seals the
// hand-in, and once the group is proved gone records the stop and reconciles the station.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

// The watcher: it waits at its latch, a pipe from the launcher, and exits with nothing started when the launcher dies
// first. Past the latch it holds the pipe until the launcher closes it or dies, then ends the whole group. The
// launcher writes started once the cook is in the group; the crash test kills the watcher there by its own SIGKILL.
const watcherScript = `IFS= read -r latch || exit 0; while IFS= read -r line; do [ "$line" != started ] || [ "$JSTACK_CRASH_AT" != watcher-started ] || kill -KILL $$; done; kill -KILL 0`

// The baseline check's time limit.
const baselineLimit = 2 * time.Minute

// The installed cook: Chipolata and its Bun under ~/.chipolata, and the native Git a confined commit needs.
func cookInstall(host initHost, root string) (string, string, error) {
	base := filepath.Join(host.Home, ".chipolata")
	for _, asset := range []string{"bin/chipolata", "libexec/bun"} {
		info, err := os.Stat(filepath.Join(base, asset))
		if err != nil || !info.Mode().IsRegular() || info.Mode()&0111 == 0 {
			return "", "", fmt.Errorf("install Chipolata at %s: %s is missing", base, asset)
		}
	}
	if at, err := filepath.Rel(root, base); err == nil && filepath.IsLocal(at) {
		return "", "", errors.New("install Chipolata outside the kitchen's checkout")
	}
	cmd := exec.Command("/usr/bin/xcrun", "--find", "git")
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	out, err := cmd.Output()
	if err == nil {
		if git, err := filepath.EvalSymlinks(strings.TrimSpace(string(out))); err == nil && filepath.IsAbs(git) && git != "/usr/bin/git" {
			return base, git, nil
		}
	}
	return "", "", errors.New("install Xcode or the Command Line Tools: a cook commits with the native Git")
}

// A launcher's view of its launch: every change re-reads the record under the cook slots lock, since park_cook,
// a revocation and the launcher itself all write it.
type launcher struct {
	ctx  context.Context
	host initHost
	code initCheckout
	id   string
	base string
	git  string
	pgid int
	mu   sync.Mutex
}

func (r *launcher) update(fn func(l *launchRecord) error) (launchRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	unlock, err := cookSlotsLock(r.code)
	if err != nil {
		return launchRecord{}, err
	}
	defer unlock()
	l, _, err := launchRead(r.code, r.id)
	if err != nil {
		return l, err
	}
	return l, fn(&l)
}

func (r *launcher) read() launchRecord {
	l, _, _ := launchRead(r.code, r.id)
	return l
}

// Whether the launch's authority still holds: its allocation not ended, and the binding and grant it was admitted
// under still the current ones.
func (r *launcher) granted(l launchRecord) error {
	if l.Ended != "" {
		return refuse("ended", "The allocation has ended: "+l.Ended, "Stop.")
	}
	c := chefCall{host: r.host, code: r.code, account: filepath.Dir(r.host.Grants)}
	return asRefusal(chefGranted(r.ctx, c, l.Actor))
}

func runLaunchCook(host initHost, root, allocation string) int {
	code, err := initIdentity(root)
	if err != nil || code.Root != root || code.Worktree != root {
		fmt.Fprintln(os.Stderr, "jstack launcher: not a kitchen's main checkout:", root)
		return 2
	}
	r := &launcher{ctx: context.Background(), host: host, code: code, id: allocation}
	say := func(format string, a ...any) { fmt.Fprintf(os.Stderr, "jstack launcher: "+format+"\n", a...) }

	// Step 3, spawned: the launch is prepared, its authority holds, and the watcher waits at its latch.
	latchR, latchW, err := os.Pipe()
	if err != nil {
		say("%v", err)
		return 2
	}
	var watcher *exec.Cmd
	l, err := r.update(func(l *launchRecord) error {
		if l.State != "prepared" {
			return fmt.Errorf("launch %s is %q, not prepared", allocation, l.State)
		}
		if err := r.granted(*l); err != nil {
			launchUndo(r.ctx, code, l, err.Error())
			return err
		}
		base, git, err := cookInstall(host, root)
		if err != nil {
			launchUndo(r.ctx, code, l, err.Error())
			return err
		}
		r.base, r.git = base, git
		if err := cookSandbox(r.ctx, host, code, *l, base); err != nil {
			launchUndo(r.ctx, code, l, "the trust boundary refused the launch: "+err.Error())
			return err
		}
		watcher = exec.Command("/bin/sh", "-c", watcherScript)
		watcher.Stdin, watcher.Env = latchR, []string{"PATH=/usr/bin:/bin", "JSTACK_CRASH_AT=" + os.Getenv("JSTACK_CRASH_AT")}
		watcher.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		if err := watcher.Start(); err != nil {
			launchUndo(r.ctx, code, l, "the watcher could not start: "+err.Error())
			return err
		}
		r.pgid = watcher.Process.Pid
		l.Identity = &launchIdentity{bootSession(), os.Getpid(), procStart(os.Getpid()), r.pgid, procStart(r.pgid)}
		return launchMove(code, l, "spawned", 3)
	})
	latchR.Close()
	if err != nil {
		say("%v", err)
		return 3
	}
	// No cook runs without its watcher: once the watcher is gone, by its own end or any other, the launcher ends the
	// group itself, and a latch that cannot open starts no cook.
	go func() {
		watcher.Wait()
		syscall.Kill(-r.pgid, syscall.SIGKILL)
	}()
	// The cook sets its terminal's modes, which only the terminal's foreground group may do.
	terminalForeground(r.pgid)
	crashPoint("launch-spawned")
	if _, err := latchW.Write([]byte("open\n")); err != nil {
		say("the latch could not open: %v", err)
		return r.finish(latchW)
	}

	// Step 4, started: Chipolata in the group, with only descriptors 0 to 6. It builds on the station's head: the base,
	// or a parked cook's wip commit on it, which a resume carries on from. The seal still measures from the base.
	head, err := stationRun(r.ctx, l.Station, "rev-parse", "--verify", "HEAD^{commit}")
	if err == nil {
		_, err = stationRun(r.ctx, l.Station, "merge-base", "--is-ancestor", l.Base, head)
	}
	if err != nil {
		say("the station's head does not carry on from its base %s: %v", l.Base, err)
		return r.finish(latchW)
	}
	if l.Role == "review" {
		return r.review(host, l, latchW)
	}
	pipes := [4][2]*os.File{}
	for i := range pipes {
		if pipes[i][0], pipes[i][1], err = os.Pipe(); err != nil {
			say("%v", err)
			return r.finish(latchW)
		}
	}
	handIn, handInW := pipes[0][0], pipes[0][1]   // 3: the cook writes its finalise byte and completion
	answerR, answer := pipes[1][0], pipes[1][1]   // 4: jstack answers the finalise
	cardIn, cardInW := pipes[2][0], pipes[2][1]   // 5: the cook's card requests
	cardOutR, cardOut := pipes[3][0], pipes[3][1] // 6: jstack's card answers
	cook := exec.Command(filepath.Join(r.base, "bin/chipolata"), "--managed-cook")
	cook.Dir = l.Station
	cook.Env = initChipolataEnv(host, filepath.Join(r.base, "libexec"))
	cook.Stdin, cook.Stdout, cook.Stderr = bytes.NewReader(managedWriterRequest(l, head, r.git)), os.Stdout, os.Stderr
	cook.ExtraFiles = []*os.File{handInW, answerR, cardInW, cardOutR}
	cook.SysProcAttr = &syscall.SysProcAttr{Setpgid: true, Pgid: r.pgid}
	if err := cook.Start(); err != nil {
		say("Chipolata could not start: %v", err)
		return r.finish(latchW)
	}
	for _, f := range []*os.File{handInW, answerR, cardInW, cardOutR} {
		f.Close()
	}
	if _, err := r.update(func(l *launchRecord) error {
		l.Chipolata = cook.Process.Pid
		return launchMove(code, l, "started", 4)
	}); err != nil {
		say("%v", err)
	}
	latchW.Write([]byte("started\n"))
	crashPoint("launch-started")

	var work sync.WaitGroup
	work.Add(2)
	ready := make(chan struct{})
	go func() { defer work.Done(); r.cardChannel(cardIn, cardOut, ready) }()
	go func() { defer work.Done(); r.finalise(handIn, answer) }()
	go r.watch(latchW, ready)
	cook.Wait()
	work.Wait()
	return r.finish(latchW)
}

func managedWriterRequest(l launchRecord, head, git string) []byte {
	request, _ := json.Marshal(map[string]any{"Version": 2, "Station": l.Station, "Slice": sliceKey(l.Card, l.Slice), "Holder": l.Holder, "Card": l.Card,
		"AllocationID": l.Allocation, "Brief": l.Brief, "Check": l.Check.Source, "Model": l.Model, "Base": head, "AllocationBase": l.Base, "Git": git})
	return request
}

func cmpOr(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// Stops the group once the ready wait, a park's deadline or a revocation says so. A hand-in past a durable yes is not
// stopped by a revocation: it finishes, and is sealed from its evidence as revoked.
func (r *launcher) watch(latch *os.File, ready chan struct{}) {
	start := time.Now()
	for range time.Tick(time.Second) {
		l := r.read()
		if !l.live() || l.State == "stopping" {
			return
		}
		select {
		case <-ready:
		default:
			if time.Since(start) > launchPatience {
				syscall.Kill(-r.pgid, syscall.SIGKILL)
				return
			}
		}
		if r.granted(l) != nil {
			var d finaliseDecision
			if found, _ := recordRead(finaliseFile(r.code, l.Allocation), &d); !found || d.Answer != "yes" {
				syscall.Kill(-r.pgid, syscall.SIGKILL)
				return
			}
		}
		if l.Park != nil {
			if deadline, err := time.Parse(time.RFC3339, l.Park.Deadline); err == nil && time.Now().After(deadline) {
				syscall.Kill(-r.pgid, syscall.SIGKILL)
				return
			}
		}
	}
}

// Makes pgid the foreground process group of the launcher's terminal, when it has one. The launcher ignores SIGTTOU,
// so it can take the terminal back from the background once the cook's group is gone.
func terminalForeground(pgid int) {
	signal.Ignore(syscall.SIGTTOU)
	p := int32(pgid)
	syscall.Syscall(syscall.SYS_IOCTL, os.Stdout.Fd(), syscall.TIOCSPGRP, uintptr(unsafe.Pointer(&p)))
}

// Step 6: once the cook exits, stopping; the latch closed, so the watcher ends the group; once the group is proved
// gone, stopped, the station reconciled and the slot given back.
func (r *launcher) finish(latch *os.File) int {
	defer terminalForeground(syscall.Getpgrp())
	r.update(func(l *launchRecord) error {
		if l.live() {
			return launchMove(r.code, l, "stopping", 7)
		}
		return nil
	})
	latch.Close()
	for deadline := time.Now().Add(5 * time.Second); r.pgid > 0 && !errors.Is(syscall.Kill(-r.pgid, 0), syscall.ESRCH); {
		if time.Now().After(deadline) {
			syscall.Kill(-r.pgid, syscall.SIGKILL)
		}
		time.Sleep(50 * time.Millisecond)
	}
	r.update(func(l *launchRecord) error {
		if l.live() {
			return launchStopped(r.ctx, r.host, r.code, l)
		}
		return nil
	})
	return 0
}

// One line on the card channel.
type cardRequest struct {
	Request string `json:"request"`
	Verb    string `json:"verb"`
	// A cook may name its card; any other card is refused, since a cook writes only its allocation's card.
	Card       string   `json:"card"`
	Allocation string   `json:"allocation"`
	Item       string   `json:"item"`
	Result     string   `json:"result"`
	Evidence   string   `json:"evidence"`
	Note       string   `json:"note"`
	Text       string   `json:"text"`
	Paths      []string `json:"paths"`
	Why        string   `json:"why"`
	Commit     string   `json:"commit"`
}

// The card channel: ready first, then lease checks, card writes and parked, each answered on one line naming its
// request. Every request after the allocation ends is refused, code ended.
func (r *launcher) cardChannel(in, out *os.File, ready chan struct{}) {
	defer in.Close()
	defer out.Close()
	scan := bufio.NewScanner(in)
	scan.Buffer(make([]byte, 4096), 64<<10)
	send := func(v map[string]any) {
		data, _ := json.Marshal(v)
		out.Write(append(data, '\n'))
	}
	confirmed := false
	for scan.Scan() {
		var req cardRequest
		if err := json.Unmarshal(scan.Bytes(), &req); err != nil || !chefOperation.MatchString(req.Request) {
			send(map[string]any{"request": req.Request, "verb": req.Verb, "status": "refused", "code": "bad-request", "reason": "a request is one JSON object with a request ID"})
			continue
		}
		switch {
		case !confirmed && req.Verb != "ready":
			send(map[string]any{"request": req.Request, "verb": req.Verb, "status": "refused", "code": "not-ready", "reason": "send ready first"})
		case req.Verb == "ready":
			if confirmed || req.Allocation != r.id {
				send(map[string]any{"request": req.Request, "verb": "stop", "reason": "ready names another allocation, or came twice"})
				continue
			}
			// The cook is ready: the ready wait ends here, and the baseline in confirm runs to its own limit.
			close(ready)
			answer := r.confirm()
			answer["request"] = req.Request
			send(answer)
			if answer["verb"] != "go" {
				return
			}
			confirmed = true
		case req.Verb == "lease":
			send(r.lease(req))
			// A running cook's launcher, killed with its cook mid-work, for the watcher's test.
			crashPoint("launch-lease")
		case req.Verb == "claim" || req.Verb == "suggest" || req.Verb == "log":
			send(r.cardWrite(req))
		case req.Verb == "parked":
			l, _ := r.update(func(l *launchRecord) error {
				l.Reason = "parked at " + req.Commit
				return recordCommit(r.code, l.Operation, 0, launchFile(r.code, l.Allocation), l)
			})
			send(map[string]any{"request": req.Request, "verb": "parked", "status": "done", "commit": req.Commit, "allocation": l.Allocation})
		default:
			send(map[string]any{"request": req.Request, "verb": req.Verb, "status": "refused", "code": "bad-verb", "reason": req.Verb + " is not a card channel verb"})
		}
	}
}

// Step 5, confirmed: the binding and grants again, then the card taken in one plans commit at its version from
// admission, the launch's commit point. Then the slice's check runs once at the base, its baseline is recorded, the
// grants are checked again, and the answer is go with the baseline, or stop.
func (r *launcher) confirm() map[string]any {
	stop := func(why string) map[string]any { return map[string]any{"verb": "stop", "reason": why} }
	l, err := r.update(func(l *launchRecord) error {
		if err := r.granted(*l); err != nil {
			return err
		}
		b, err := bindingRead(r.code)
		if err != nil || b == nil {
			return refuse("revoked", "the binding is unreadable", "Stop.")
		}
		var was any
		if l.Was != "" {
			was = l.Was
		}
		take := map[string]any{"do": "take", "slice": l.Slice, "holder": l.Holder, "allocation": l.Allocation, "was": was}
		if _, err := plansBrokerWrite(r.ctx, r.host, r.code, b, l.Operation, 5, "jstack", "jstack", l.Card, l.Version, []any{take}, time.Now()); err != nil {
			return fmt.Errorf("the card could not be taken: %w", err)
		}
		crashPoint("launch-card-taken")
		if err := launchMove(r.code, l, "confirmed", 6, event{Kind: "launch", Subject: l.Allocation, Outcome: "confirmed", Record: "launches/" + l.Allocation, Final: true}); err != nil {
			return err
		}
		launchOutcome(r.code, *l, "confirmed")
		return nil
	})
	if err != nil {
		r.update(func(l *launchRecord) error {
			l.Reason = err.Error()
			return recordCommit(r.code, l.Operation, 0, launchFile(r.code, l.Allocation), l)
		})
		return stop(err.Error())
	}
	crashPoint("launch-confirmed")
	baseline := r.baseline(l)
	l, err = r.update(func(l *launchRecord) error {
		l.Baseline = &baseline
		if err := recordCommit(r.code, l.Operation, 0, launchFile(r.code, l.Allocation), l); err != nil {
			return err
		}
		return r.granted(*l)
	})
	crashPoint("launch-baseline")
	if err != nil {
		return stop(err.Error())
	}
	shown := map[string]any{"outcome": baseline.Outcome, "status": baseline.Status, "output": baseline.Output}
	if baseline.Outcome == "blocked" {
		r.update(func(l *launchRecord) error {
			l.Reason = "blocked: the check could not run at the base"
			return recordCommit(r.code, l.Operation, 0, launchFile(r.code, l.Allocation), l)
		})
		return map[string]any{"verb": "stop", "reason": "the slice's check could not run at the base", "baseline": shown}
	}
	return map[string]any{"verb": "go", "baseline": shown}
}

// Runs the slice's check once at the station's base, in the group, under the Seatbelt profile the cook's own check
// runs under, with a scratch folder as its home, and keeps the run in its own folder.
func (r *launcher) baseline(l launchRecord) launchBaseline {
	at := time.Now().UTC()
	run := filepath.Join("runs", "baseline", at.Format("20060102T150405Z")+"_"+l.Allocation)
	dir := filepath.Join(cookRecords(r.code), run)
	os.MkdirAll(dir, 0700)
	ctx, stop := context.WithTimeout(r.ctx, baselineLimit)
	defer stop()
	var stdout, stderr bytes.Buffer
	scratch, err := runFolder()
	if err == nil {
		defer os.RemoveAll(scratch)
		var profile string
		if profile, err = cookProfile(ctx, r.host, r.base, l.Station, scratch); err == nil {
			cmd := exec.CommandContext(ctx, "/usr/bin/sandbox-exec", "-p", profile, filepath.Join(r.base, "libexec/bun"), "--config=/dev/null", "--no-install", "--no-env-file", "-e", l.Check.Source)
			cmd.Dir = l.Station
			cmd.Env = runnerEnv(r.host.Home, scratch)
			cmd.Stdout, cmd.Stderr = &stdout, &stderr
			cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true, Pgid: r.pgid}
			cmd.WaitDelay = 5 * time.Second
			err = cmd.Run()
		}
	}
	result := launchBaseline{Outcome: "passed", At: at.Format(time.RFC3339Nano), Run: run}
	var exit *exec.ExitError
	switch {
	case ctx.Err() != nil:
		result.Outcome, result.Status = "blocked", -1
		stderr.WriteString("\njstack: the check passed its time limit at the base\n")
	case errors.As(err, &exit) && exit.ExitCode() == 125:
		result.Outcome, result.Status = "blocked", 125
	case errors.As(err, &exit):
		result.Outcome, result.Status = "failed", exit.ExitCode()
	case err != nil:
		result.Outcome, result.Status = "blocked", -1
		stderr.WriteString("\njstack: " + err.Error() + "\n")
	}
	output := stdout.String() + stderr.String()
	if len(output) > 4000 {
		output = output[len(output)-4000:]
	}
	result.Output = output
	os.WriteFile(filepath.Join(dir, "stdout"), stdout.Bytes(), 0600)
	os.WriteFile(filepath.Join(dir, "stderr"), stderr.Bytes(), 0600)
	data, _ := json.Marshal(result)
	chefWriteFile(filepath.Join(dir, "result.json"), data)
	return result
}

// A lease check: the heartbeat renewed in the station's record while this allocation holds it, and the park signal.
func (r *launcher) lease(req cardRequest) map[string]any {
	held := false
	var park any
	r.update(func(l *launchRecord) error {
		key := sliceKey(l.Card, l.Slice)
		st, _, err := stationRead(r.code, key)
		held = err == nil && r.granted(*l) == nil && l.State == "confirmed" && st.Allocation == l.Allocation && st.Holder == l.Holder
		if l.Park != nil {
			park = map[string]string{"deadline": l.Park.Deadline}
		}
		if !held {
			return nil
		}
		st.Heartbeat = nowText()
		return recordCommit(r.code, l.Operation, 0, stationFile(r.code, key), st)
	})
	return map[string]any{"request": req.Request, "verb": "lease", "held": held, "park": park}
}

// A claim, suggest or log: one card write on the allocation's own card, keyed by the allocation and the request ID,
// so a repeat answers the first reply and another body under the same ID is refused as a conflict. A suggest that
// names paths also appends a scope event, requested. The plans commit is the write's commit point: a write killed
// after it and before its receipt finishes from that commit on the repeat, or at the launch's stop, whatever happened
// to the allocation since.
func (r *launcher) cardWrite(req cardRequest) map[string]any {
	answer := map[string]any{"request": req.Request, "verb": req.Verb}
	refused := func(code, why string) map[string]any {
		answer["status"], answer["code"], answer["reason"] = "refused", code, why
		return answer
	}
	body, _ := json.Marshal(req)
	digest := opDigest(body)
	var reply map[string]any
	_, err := r.update(func(l *launchRecord) error {
		key := operationKey(l.Kitchen, "alloc-"+l.Allocation, req.Request)
		dir := opKitchenDir(r.code)
		rec, err := opRead(dir, key)
		if err != nil {
			return err
		}
		done := func(commit string) (err error) {
			reply, err = cardWriteDone(r.code, *l, rec, req, commit)
			return err
		}
		b, bindingErr := bindingRead(r.code)
		if rec != nil {
			if rec.Digest != digest {
				reply = refused("conflict", "request "+req.Request+" already ran with another body")
				return nil
			}
			if rec.Receipt != nil {
				return json.Unmarshal(rec.Receipt, &reply)
			}
			if bindingErr == nil && b != nil {
				plans, err := initIdentity(b.Binding.PlansRoot)
				if err != nil {
					return err
				}
				commit, err := plansFindCommit(r.ctx, plans, b.Binding.PlansBranch, key, 1)
				if err != nil {
					return err
				}
				if commit != "" {
					return done(commit)
				}
			}
		}
		// Every request after the allocation ends is refused, and a revocation ends it.
		if l.State != "confirmed" {
			reply = refused("ended", "the allocation has ended")
			return nil
		}
		if err := r.granted(*l); err != nil {
			rf, ok := err.(refusal)
			if !ok {
				return err
			}
			reply = refused("ended", rf.Message)
			return nil
		}
		if req.Card != "" && req.Card != l.Card {
			reply = refused("wrong-card", "this allocation writes only "+l.Card+", not "+req.Card)
			return nil
		}
		if bindingErr != nil || b == nil {
			return errors.New("the binding is unreadable")
		}
		if rec == nil {
			rec = &opRecord{ID: key, Caller: "alloc-" + l.Allocation, Destination: l.Kitchen, Route: "card " + req.Verb, Parent: l.Operation, Request: body, Digest: digest}
			if _, err := opCreate(dir, *rec); err != nil {
				return err
			}
		}
		var action map[string]any
		switch req.Verb {
		case "claim":
			action = map[string]any{"do": "claim", "item": req.Item, "result": req.Result, "evidence": req.Evidence, "note": req.Note}
		case "log":
			action = map[string]any{"do": "log", "text": req.Text}
		case "suggest":
			action = map[string]any{"do": "suggest", "text": req.Text}
		}
		commit, err := plansBrokerWrite(r.ctx, r.host, r.code, b, key, 1, "agent", l.Holder, l.Card, "", []any{action}, time.Now())
		if rf, ok := err.(refusal); ok {
			reply = refused(rf.Code, rf.Message)
			return cardReceipt(r.code, rec, reply)
		} else if err != nil {
			return err
		}
		crashPoint("card-write-committed")
		return done(commit)
	})
	if err != nil {
		return refused("could-not-run", err.Error())
	}
	return reply
}

// Finishes a card write from its plans commit: a suggest that names paths records its scope request, then the receipt
// answers every repeat. A scope record that exists already has its event in the log, or in the pending marker the next
// holder of the log settles, so a repeat never writes it again and the log holds scope requested once (R-JSTK-40).
func cardWriteDone(code initCheckout, l launchRecord, rec *opRecord, req cardRequest, commit string) (map[string]any, error) {
	reply := map[string]any{"request": req.Request, "verb": req.Verb, "status": "done", "commit": commit}
	if req.Verb == "suggest" && len(req.Paths) > 0 {
		id := "scope/" + l.Allocation + "-" + req.Request
		file := filepath.Join(cookRecords(code), id+".json")
		if _, err := os.Lstat(file); errors.Is(err, os.ErrNotExist) {
			scope := map[string]any{"paths": req.Paths, "why": cmpOr(req.Why, req.Text), "card": l.Card, "slice": sliceKey(l.Card, l.Slice), "allocation": l.Allocation}
			if err := recordCommit(code, rec.ID, 2, file, scope,
				event{Kind: "scope", Subject: sliceKey(l.Card, l.Slice), Outcome: "requested", Record: id, Final: true}); err != nil {
				return nil, err
			}
		} else if err != nil {
			return nil, err
		}
	}
	return reply, cardReceipt(code, rec, reply)
}

// Writes a card write's reply as its receipt and outcome.
func cardReceipt(code initCheckout, rec *opRecord, reply map[string]any) error {
	rec.Receipt, _ = json.Marshal(reply)
	rec.Outcome = rec.Receipt
	return opReplace(opKitchenDir(code), *rec)
}

// Finishes each of the allocation's card writes killed past its plans commit and before its receipt, so a stopped
// launch leaves none half done, whether or not its cook ever repeats the request. One plans log finds them all.
func cardWritesFinish(ctx context.Context, code initCheckout, l launchRecord) error {
	b, err := bindingRead(code)
	if err != nil || b == nil {
		return err
	}
	plans, err := initIdentity(b.Binding.PlansRoot)
	if err != nil {
		return err
	}
	prefix := operationKey(l.Kitchen, "alloc-"+l.Allocation, "")
	out, err := initLandingRefRead(ctx, plans, "log", "-F", "--grep", "Plans-Operation: "+prefix,
		"--format=%H%x00%(trailers:key=Plans-Operation,valueonly,separator=%x2C)%x00%(trailers:key=Plans-Step,valueonly,separator=%x2C)%x1e", b.Binding.PlansBranch)
	if err != nil {
		return err
	}
	for _, entry := range strings.Split(out, "\x1e") {
		parts := strings.Split(strings.TrimSpace(entry), "\x00")
		if len(parts) != 3 || !strings.HasPrefix(strings.TrimSpace(parts[1]), prefix) || strings.TrimSpace(parts[2]) != "1" {
			continue
		}
		rec, err := opRead(opKitchenDir(code), strings.TrimSpace(parts[1]))
		if err != nil {
			return err
		}
		if rec == nil || rec.Receipt != nil || !strings.HasPrefix(rec.Route, "card ") {
			continue
		}
		var req cardRequest
		if err := json.Unmarshal(rec.Request, &req); err != nil {
			return err
		}
		if _, err := cardWriteDone(code, l, rec, req, parts[0]); err != nil {
			return err
		}
	}
	return nil
}

// The hand-in pair: the cook's one finalise byte, decided under the cook slots lock and made durable before the
// answer byte, then the completion and the seal from evidence.
func (r *launcher) finalise(in, answer *os.File) {
	defer in.Close()
	defer answer.Close()
	var flag [1]byte
	if _, err := io.ReadFull(in, flag[:]); err != nil || flag[0] != 1 {
		return
	}
	var d finaliseDecision
	_, err := r.update(func(l *launchRecord) error {
		if found, err := recordRead(finaliseFile(r.code, l.Allocation), &d); err != nil || found {
			return err
		}
		d = finaliseDecision{Allocation: l.Allocation, Answer: "yes", Base: l.Base, CheckRevision: l.Check.Revision}
		if err := r.granted(*l); err != nil {
			d.Answer, d.Reason = "no", err.Error()
		} else if l.State != "confirmed" {
			d.Answer, d.Reason = "no", fmt.Sprintf("the launch is %s, not confirmed", l.State)
		}
		snapshot, err := stationSnapshot(r.ctx, l.Station, l.Check.Inputs, "")
		if err != nil && d.Answer == "yes" {
			d.Answer, d.Reason = "no", err.Error()
		}
		d.Snapshot = snapshot
		// A no is its own finalise operation's end, as a seal is: the launch's operation ends at its stop.
		if d.Answer != "yes" {
			return recordCommit(r.code, operationKey(l.Kitchen, "alloc-"+l.Allocation, "finalise"), 0, finaliseFile(r.code, l.Allocation), d,
				event{Kind: "hand-in", Subject: sliceKey(l.Card, l.Slice), Outcome: "refused", Record: "finalise/" + l.Allocation + ".json", Final: true})
		}
		return recordCommit(r.code, l.Operation, 0, finaliseFile(r.code, l.Allocation), d)
	})
	crashPoint("finalise-decided")
	if err != nil || d.Answer != "yes" {
		answer.Write([]byte{0})
		return
	}
	if _, err := answer.Write([]byte{1}); err != nil {
		return
	}
	answer.Close()
	data, _ := io.ReadAll(io.LimitReader(in, 256<<10))
	var completion initChipolataCompletion
	json.Unmarshal(bytes.TrimSpace(data), &completion)
	crashPoint("finalise-completed")
	r.update(func(l *launchRecord) error {
		return stationSeal(r.ctx, r.host, r.code, *l, d, completion.SessionID, completion.Commit)
	})
}

// The digest of a station's check inputs: the tree listing of those paths, from rev, or from the working tree with
// every change staged when rev is empty.
func stationSnapshot(ctx context.Context, station string, inputs []string, rev string) (string, error) {
	tree := rev + "^{tree}"
	if rev == "" {
		var err error
		if tree, err = stationTree(ctx, station); err != nil {
			return "", err
		}
	}
	listing, err := stationRun(ctx, station, append([]string{"ls-tree", "-r", tree, "--"}, inputs...)...)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(listing))
	return hex.EncodeToString(sum[:]), nil
}

// The tree of a station's working tree with every change staged, ignored files excepted, written from a throwaway
// index so the station's own index is left as it is.
func stationTree(ctx context.Context, station string) (string, error) {
	index, err := os.CreateTemp("", "jstack-index-*")
	if err != nil {
		return "", err
	}
	index.Close()
	defer os.Remove(index.Name())
	var tree string
	for _, args := range [][]string{{"read-tree", "HEAD"}, {"add", "-A"}, {"write-tree"}} {
		cmd := stationGit(ctx, station, args...)
		cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+index.Name())
		out, err := cmd.Output()
		if err != nil {
			return "", fmt.Errorf("git %s: %w", args[0], err)
		}
		tree = strings.TrimSpace(string(out))
	}
	return tree, nil
}

// Seals one candidate from durable evidence: the cook's journal and check log, the station's HEAD on its slice branch
// above the base, and check inputs at HEAD whose digest is the decision's. A candidate sealed after a revocation is
// recorded as never eligible to land. Anything that does not match leaves the station unresolved.
func stationSeal(ctx context.Context, host initHost, code initCheckout, l launchRecord, d finaliseDecision, session, commit string) error {
	key := sliceKey(l.Card, l.Slice)
	dir := filepath.Join(cookRecords(code), "review", l.Allocation)
	handIn := filepath.Join(dir, "handin.json")
	op := operationKey(l.Kitchen, "alloc-"+l.Allocation, "finalise")
	st, _, _ := stationRead(code, key)
	var sealed map[string]any
	if found, _ := recordRead(handIn, &sealed); found {
		st.State, st.Candidate, st.Holder = "sealed", fmt.Sprint(sealed["candidate"]), ""
		return recordCommit(code, op, 0, stationFile(code, key), st)
	}
	err := stationEvidence(ctx, host, l, d, session, commit)
	if err != nil {
		st.State, st.Reason = "unresolved", err.Error()
		// The station is unresolved, its result as station reconcile reports one, so the chef is told of it.
		return recordCommit(code, op, 1, stationFile(code, key), st, event{Kind: "park", Subject: key, Outcome: "unresolved", Record: "stations/" + key, Final: true})
	}
	os.MkdirAll(dir, 0700)
	patch, _ := stationGit(ctx, l.Station, "diff", "--binary", d.Base, commit).Output()
	os.WriteFile(filepath.Join(dir, "candidate.patch"), patch, 0600)
	stationRun(ctx, l.Station, "bundle", "create", filepath.Join(dir, "candidate.bundle"), "refs/heads/slice/"+key, "^"+d.Base)
	eligible, why := true, ""
	if err := (&launcher{ctx: ctx, host: host, code: code}).granted(l); err != nil {
		eligible, why = false, "revoked after the finalise decision: "+err.Error()
	}
	diff := sha256.Sum256(patch)
	record := map[string]any{"candidate": commit, "base": d.Base, "allocation": l.Allocation, "card": l.Card, "slice": key, "holder": l.Holder,
		"check_revision": d.CheckRevision, "check": l.Check.ID, "snapshot": d.Snapshot, "session": session, "diff_sha256": hex.EncodeToString(diff[:]),
		"eligible": eligible, "reason": why, "sealed_at": nowText()}
	if err := recordCommit(code, op, 1, handIn, record, event{Kind: "hand-in", Subject: commit, Outcome: "sealed", Record: "review/" + l.Allocation + "/handin.json", Final: true}); err != nil {
		return err
	}
	st.State, st.Candidate, st.Holder, st.Reason = "sealed", commit, "", why
	return recordCommit(code, op, 0, stationFile(code, key), st)
}

// Checks the evidence a seal rests on.
func stationEvidence(ctx context.Context, host initHost, l launchRecord, d finaliseDecision, session, commit string) error {
	key := sliceKey(l.Card, l.Slice)
	if d.Answer != "yes" || d.Allocation != l.Allocation || d.Base != l.Base || d.CheckRevision != l.Check.Revision {
		return errors.New("the finalise decision does not admit this allocation's hand-in")
	}
	if !initAllocationID.MatchString(session) || !initCommitID.MatchString(commit) || commit == d.Base {
		return errors.New("the completion names no session and new commit")
	}
	private, err := os.OpenRoot(filepath.Join(host.Home, ".chipolata-sessions"))
	if err != nil {
		return err
	}
	defer private.Close()
	var pass initChipolataPass
	data, err := private.ReadFile(session + ".jsonl")
	if err != nil {
		return err
	}
	for _, line := range bytes.Split(data, []byte{'\n'}) {
		var e struct {
			Type     string
			Evidence struct {
				Check  string
				Status *int
				Log    initChipolataLog
			}
		}
		if json.Unmarshal(line, &e) == nil && e.Type == "plate_ready" {
			pass.Check, pass.Log.initChipolataLog = e.Evidence.Check, e.Evidence.Log
		}
	}
	if pass.Check != initChipolataCheckHash(filepath.Join(host.Home, ".chipolata"), l.Check.Source) || pass.Log.Bytes == nil {
		return errors.New("the journal's check is not the allocation's check")
	}
	want := initChipolataAssignment{key, l.Holder, l.Card, l.Allocation}
	record := initChipolataCompletion{SessionID: session, Commit: commit}
	if err := initChipolataVerifyJournal(private, host.Owner, initCheckout{Worktree: l.Station}, record, want, pass); err != nil {
		return err
	}
	if err := initChipolataVerifyLog(private, host.Owner, session, pass.Log.initChipolataLog); err != nil {
		return err
	}
	if head, err := stationRun(ctx, l.Station, "rev-parse", "refs/heads/slice/"+key); err != nil || head != commit {
		return errors.New("the station's slice branch is not at the handed-in commit")
	}
	if _, err := stationRun(ctx, l.Station, "merge-base", "--is-ancestor", d.Base, commit); err != nil {
		return errors.New("the handed-in commit is not above the base")
	}
	if snapshot, err := stationSnapshot(ctx, l.Station, l.Check.Inputs, commit); err != nil || snapshot != d.Snapshot {
		return errors.New("the check inputs at the handed-in commit are not the ones the decision checked")
	}
	return nil
}

// The session whose journal is this allocation's, for a recovery that has no completion.
func stationSession(host initHost, allocation string) string {
	dir := filepath.Join(host.Home, ".chipolata-sessions")
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		name, ok := strings.CutSuffix(e.Name(), ".jsonl")
		if !ok {
			continue
		}
		f, err := os.Open(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		line, _ := bufio.NewReader(f).ReadString('\n')
		f.Close()
		if strings.Contains(line, `"allocationId":"`+allocation+`"`) {
			return name
		}
	}
	return ""
}

// station reconcile: settles a station once its launch is proved stopped, from its finalise decision and evidence,
// as station recovery's table sets out, and appends its result as a park or hand-in event under op. It lands nothing
// and never drops unsaved work. A repeat that finds the station as it left it writes and announces nothing.
func stationReconcile(ctx context.Context, host initHost, code initCheckout, l launchRecord, op string) {
	key := sliceKey(l.Card, l.Slice)
	st, found, err := stationRead(code, key)
	if err != nil || !found || st.Allocation != l.Allocation {
		return
	}
	var d finaliseDecision
	decided, _ := recordRead(finaliseFile(code, l.Allocation), &d)
	if decided && d.Answer == "yes" {
		head, _ := stationRun(ctx, l.Station, "rev-parse", "HEAD")
		stationSeal(ctx, host, code, l, d, stationSession(host, l.Allocation), head)
		return
	}
	status, err := stationRun(ctx, l.Station, "status", "--porcelain", "--untracked-files=all")
	state, reason := "released", ""
	switch {
	case err != nil:
		state, reason = "unresolved", err.Error()
	case status != "":
		state, reason = "dirty", "uncommitted files: "+strings.ReplaceAll(status, "\n", "; ")
	case l.Park != nil:
		state = "parked"
	}
	if l.Reason != "" && state == "released" {
		reason = l.Reason
	}
	if st.State == state && st.Reason == reason && st.Holder == "" {
		return
	}
	st.State, st.Reason, st.Holder = state, reason, ""
	recordCommit(code, op, 2, stationFile(code, key), st, event{Kind: "park", Subject: key, Outcome: state, Record: "stations/" + key, Final: true})
}
