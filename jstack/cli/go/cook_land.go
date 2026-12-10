package main

// Level 3: gates, review and landing (specifications/jstack/api-contract.md, "Level 3"). A sealed candidate goes
// through the gate policy, then a reviewing cook, then lands on main by compare-and-swap; a card in Review is verified
// at the commit that holds its slices, and only then moves to Done.

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
)

// The level 3 routes, served only by a broker at level 3 or above.
var chefLevel3Routes = map[string]func(context.Context, chefCall, []byte) (json.RawMessage, error){
	"run_gates":      chefRunGates,
	"request_review": chefRequestReview,
	"get_review":     chefGetReview,
	"land":           chefLand,
	"verify_card":    chefVerifyCard,
	"request_repair": chefRequestRepair,
}

// The protected runner: the installed cook's own Seatbelt profile, the one its launch probes (cookSandbox), for a
// clean copy of the commit in work. A check reads only that copy, the system and the gate bundle in tools, writes
// only scratch, and has no network. The digest names the profile with those folders left out, and the sandbox that
// applies it.
func runnerProfile(ctx context.Context, host initHost, code initCheckout, work, scratch, tools string) (string, string, error) {
	cook, _, err := cookInstall(host, code.Root)
	if err != nil {
		return "", "", err
	}
	profile, err := cookProfile(ctx, host, cook, work, scratch)
	if err != nil {
		return "", "", err
	}
	folders := []string{work, "WORK", scratch, "SCRATCH", filepath.Dir(work), "RUN"}
	if tools != "" {
		profile += fmt.Sprintf("\n(allow file-read* process-exec (subpath %q))\n", tools)
		folders = append(folders, tools, "TOOLS")
	}
	return profile, sumOf(strings.NewReplacer(folders...).Replace(profile), "/usr/bin/sandbox-exec"), nil
}

// How long one check may run. A protected run is bounded by this alone, never by the request that started it: gates,
// the check on main and verification each run under context.WithoutCancel. Only the fixture binary changes it.
var runLimit = 5 * time.Minute

func sumOf(parts ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(sum[:])
}

type runCheck struct {
	ID   string   `json:"check"`
	Item string   `json:"item,omitempty"`
	Run  []string `json:"run"`
}

type runResult struct {
	runCheck
	Status  int    `json:"status"`
	Outcome string `json:"outcome"`
	Output  string `json:"output"`
}

// A protected run's end: its folder under the records, its outcome, its results, the runner's digest, the digest of
// each file in its folder, and the handle that writes its job's record.
type runOut struct {
	Run, Outcome, Runner string
	Results              []runResult
	Files                map[string]string
	h                    *runHandle
}

// Writes the job's record and final event and ends the run. A run that never started writes the record alone.
func (o runOut) end(code initCheckout, job runJob, record map[string]any, outcome string) {
	if o.h != nil {
		o.h.end(record, outcome)
		return
	}
	if job.Record != "" {
		ev := job.Event
		ev.Outcome = outcome
		recordCommit(code, job.Op, job.Step, filepath.Join(cookRecords(code), job.Record+".json"), record, ev)
	}
}

// One protected run (runs.go): a clean copy of commit from the kitchen's objects, each check run in it in order under
// the runner's profile, in a process group of its own, with its stdout, stderr and result in the run's folder. A
// check that passes runLimit ends the run timed-out, and one running when the actor grant is revoked ends it stopped.
// A check whose first word is not a path runs from tools.
func protectedRun(ctx context.Context, c chefCall, job runJob, commit, tools, follows string, checks []runCheck) runOut {
	h, err := runStart(c.code, job, commit, follows)
	return runChecks(ctx, c, h, err, commit, tools, checks)
}

// The checks of a run started already, or a failed run when it could not start.
func runChecks(ctx context.Context, c chefCall, h *runHandle, started error, commit, tools string, checks []runCheck) runOut {
	code := c.code
	out := runOut{Outcome: "passed", Results: []runResult{}}
	broken := false
	fail := func(why string) {
		out.Outcome, broken = "failed", true
		out.Results = append(out.Results, runResult{runCheck{ID: "copy"}, -1, "failed", why})
	}
	if started != nil {
		fail("the run's folder could not be made: " + started.Error())
		return out
	}
	out.Run, out.h = h.idx.Run, h
	folder := filepath.Join(cookRecords(code), out.Run)
	revoked := func() bool {
		g, err := chefCurrentGrant(c.host, code)
		_, refused := chefAsRefusal(err)
		return refused || err == nil && (g.Generation != c.actor.Generation || g.PublicKey != c.actor.Key)
	}
	if dir, err := runFolder(); err != nil {
		fail(err.Error())
	} else {
		defer os.RemoveAll(dir)
		work, scratch := filepath.Join(dir, "work"), filepath.Join(dir, "scratch")
		if err := copyAt(ctx, code, commit, dir, work); err != nil {
			fail(err.Error())
		} else if err := os.Mkdir(scratch, 0700); err != nil {
			fail(err.Error())
		}
		profile := ""
		if out.Outcome == "passed" {
			if profile, out.Runner, err = runnerProfile(ctx, c.host, code, work, scratch, tools); err != nil {
				fail(err.Error())
			}
		}
		for i, ch := range checks {
			if broken || out.Outcome == "timed-out" || out.Outcome == "stopped" {
				break
			}
			argv := slices.Clone(ch.Run)
			if !filepath.IsAbs(argv[0]) && tools != "" {
				argv[0] = filepath.Join(tools, argv[0])
			}
			step := filepath.Join(folder, fmt.Sprintf("step-%d", i+1))
			r := runStep(h, exec.Command("/usr/bin/sandbox-exec", append([]string{"-p", profile}, argv...)...), work, scratch, c.host.Home, step, revoked)
			r.runCheck = ch
			data, _ := json.Marshal(r)
			chefWriteFile(step+".json", data)
			if r.Outcome != "passed" && out.Outcome == "passed" {
				out.Outcome = r.Outcome
			}
			out.Results = append(out.Results, r)
		}
	}
	data, _ := json.Marshal(map[string]any{"outcome": out.Outcome, "commit": commit, "at": nowText(), "runner": out.Runner, "results": out.Results})
	chefWriteFile(filepath.Join(folder, "result.json"), data)
	out.Files = runFiles(code, out.Run)
	return out
}

// A run's folder, in the account's own temporary folder. Its scratch is each check's home and TMPDIR, and as on a
// runner machine no folder above that home may be written by others, as world-writable /private/tmp may: tests that
// prove an installation's folders are the owner's alone refuse such a home.
func runFolder() (string, error) {
	out, err := exec.Command("/usr/bin/getconf", "DARWIN_USER_TEMP_DIR").Output()
	if err != nil {
		return "", fmt.Errorf("the account's temporary folder: %w", err)
	}
	root, err := filepath.EvalSymlinks(strings.TrimSpace(string(out)))
	if err != nil {
		return "", err
	}
	return os.MkdirTemp(root, "jstack-run-")
}

//go:embed runner-env.json
var runnerEnvJSON []byte

type runnerToolchain struct {
	Path         []string `json:"path"`
	DeveloperDir string   `json:"developer_dir"`
	Locale       string   `json:"locale"`
}

// The milestone replay reads the same toolchain paths as the baseline and protected runner.
var runnerTools = func() runnerToolchain {
	var tools runnerToolchain
	if err := json.Unmarshal(runnerEnvJSON, &tools); err != nil {
		panic(err)
	}
	return tools
}()

func runnerEnv(home, scratch string) []string {
	paths := make([]string, 0, len(runnerTools.Path))
	for _, dir := range runnerTools.Path {
		if !filepath.IsAbs(dir) {
			dir = filepath.Join(home, dir)
		}
		paths = append(paths, dir)
	}
	return []string{
		"PATH=" + strings.Join(paths, string(os.PathListSeparator)),
		"DEVELOPER_DIR=" + runnerTools.DeveloperDir, "LC_ALL=" + runnerTools.Locale, "HOME=" + scratch, "TMPDIR=" + scratch,
	}
}

// One check of a run, its stdout and stderr in step's files, in a process group of its own that ends with it.
func runStep(h *runHandle, cmd *exec.Cmd, work, scratch, home, step string, revoked func() bool) runResult {
	r := runResult{Status: -1, Outcome: "failed"}
	if revoked() {
		r.Outcome, r.Output = "stopped", "the actor grant was revoked"
		return r
	}
	stdout, err := os.OpenFile(step+".stdout", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		r.Output = err.Error()
		return r
	}
	defer stdout.Close()
	stderr, err := os.OpenFile(step+".stderr", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		r.Output = err.Error()
		return r
	}
	defer stderr.Close()
	cmd.Dir, cmd.Stdout, cmd.Stderr = work, stdout, stderr
	cmd.Env = runnerEnv(home, scratch)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		r.Output = err.Error()
		return r
	}
	group := cmd.Process.Pid
	h.idx.Check = group
	h.save()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	limit, tick := time.NewTimer(runLimit), time.NewTicker(500*time.Millisecond)
	defer limit.Stop()
	defer tick.Stop()
	ended := ""
wait:
	for {
		select {
		case err = <-done:
			break wait
		case <-limit.C:
			ended = "timed-out"
			break wait
		case <-tick.C:
			if revoked() {
				ended = "stopped"
				break wait
			}
		}
	}
	if ended != "" {
		// The group is ended before its leader is reaped, so its ID is still its own.
		syscall.Kill(-group, syscall.SIGKILL)
		err = <-done
	}
	h.idx.Check = 0
	h.save()
	o, _ := os.ReadFile(step + ".stdout")
	e, _ := os.ReadFile(step + ".stderr")
	r.Output = tail(string(o) + string(e))
	var exit *exec.ExitError
	switch {
	case ended == "timed-out":
		r.Outcome, r.Output = ended, "timed out after "+runLimit.String()+"\n"+r.Output
	case ended == "stopped":
		r.Outcome, r.Output = ended, "stopped: the actor grant was revoked\n"+r.Output
	case err == nil:
		r.Status, r.Outcome = 0, "passed"
	case errors.As(err, &exit):
		r.Status = exit.ExitCode()
	default:
		r.Output = err.Error()
	}
	return r
}

func tail(s string) string {
	if len(s) > 4000 {
		return s[len(s)-4000:]
	}
	return s
}

// A clean copy of commit's tree, from the kitchen's own objects, in work: each blob as stored. A checkout from a
// private repository borrowing those objects, with every attribute that could change a byte unset, so no
// export-subst, export-ignore, filter or line-ending rule in the commit itself alters what runs. Paths narrows it.
func copyAt(ctx context.Context, code initCheckout, commit, dir, work string, paths ...string) error {
	repo := filepath.Join(dir, "git")
	if _, err := stationRun(ctx, dir, "init", "-q", "--bare", repo); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(repo, "objects", "info", "alternates"), []byte(filepath.Join(code.Common, "objects")+"\n"), 0600); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(repo, "info"), 0700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(repo, "info", "attributes"), []byte("* -text -eol -ident -filter -working-tree-encoding\n"), 0600); err != nil {
		return err
	}
	if err := os.MkdirAll(work, 0700); err != nil {
		return err
	}
	if len(paths) == 0 {
		paths = []string{"."}
	}
	_, err := stationRun(ctx, dir, append([]string{"--git-dir=" + repo, "--work-tree=" + work, "checkout", "-q", "-f", commit, "--"}, paths...)...)
	return err
}

// The gate policy at the grant's check revision: jstack-checks.json and its bundle folder, copied into dir. It
// answers the checks, the folder they run from and the policy's digest.
func gatePolicy(ctx context.Context, code initCheckout, revision, dir string) ([]runCheck, string, string, error) {
	manifest, err := initLandingRefRead(ctx, code, "cat-file", "blob", revision+":"+initLandingManifest)
	if err != nil {
		return nil, "", "", fmt.Errorf("%s is not a file at the check revision %s", initLandingManifest, revision)
	}
	var m struct {
		Bundle string     `json:"bundle"`
		Checks [][]string `json:"checks"`
	}
	if json.Unmarshal([]byte(manifest), &m) != nil || !repoPath(m.Bundle) || len(m.Checks) == 0 {
		return nil, "", "", errors.New(initLandingManifest + " names no bundle folder and checks")
	}
	tree, err := initLandingRefRead(ctx, code, "rev-parse", "--verify", revision+":"+m.Bundle)
	if err != nil {
		return nil, "", "", fmt.Errorf("the bundle folder %s is not at the check revision", m.Bundle)
	}
	policy := filepath.Join(dir, "policy")
	if err := copyAt(ctx, code, revision, dir, policy, m.Bundle); err != nil {
		return nil, "", "", err
	}
	checks := make([]runCheck, 0, len(m.Checks))
	for i, argv := range m.Checks {
		if len(argv) == 0 || strings.Contains(argv[0], "..") {
			return nil, "", "", fmt.Errorf("gate check %d has no command in the bundle", i+1)
		}
		checks = append(checks, runCheck{ID: fmt.Sprintf("gate-%d", i+1), Run: argv})
	}
	return checks, filepath.Join(policy, m.Bundle), sumOf(manifest, strings.TrimSpace(tree)), nil
}

// The kitchen's switch on, or a refusal.
func kitchenOn(code initCheckout) error {
	if s, _, err := switchRead(code); err != nil {
		return err
	} else if s.State != "on" {
		return chefRefusal{"kitchen-off", "The kitchen is off", "Ask the chef to switch the kitchen on."}
	}
	return nil
}

// Every record of one kind, as maps.
func recordsOf(code initCheckout, top string) []map[string]any {
	files, _ := filepath.Glob(filepath.Join(cookRecords(code), top, "*.json"))
	slices.Sort(files)
	var out []map[string]any
	for _, f := range files {
		var r map[string]any
		if found, err := recordRead(f, &r); found && err == nil {
			out = append(out, r)
		}
	}
	return out
}

// The sealed hand-in whose candidate is this commit, eligible to land.
func handInOf(code initCheckout, candidate string) (map[string]any, error) {
	files, _ := filepath.Glob(filepath.Join(cookRecords(code), "review", "*", "handin.json"))
	for _, f := range files {
		var h map[string]any
		if found, err := recordRead(f, &h); found && err == nil && h["candidate"] == candidate {
			if h["eligible"] != true {
				return nil, chefRefusal{"not-eligible", candidate + " was sealed after its grant was revoked: " + fmt.Sprint(h["reason"]), "Open a new cook for the slice."}
			}
			return h, nil
		}
	}
	return nil, chefRefusal{"no-candidate", candidate + " is not a sealed candidate of this kitchen", "Name the candidate a hand-in sealed event gives."}
}

// The latest record of kind top for the candidate that holds, by match.
func latestFor(code initCheckout, top, candidate string, match func(map[string]any) bool) map[string]any {
	var found map[string]any
	for _, r := range recordsOf(code, top) {
		if r["candidate"] == candidate && match(r) && (found == nil || fmt.Sprint(r["at"]) > fmt.Sprint(found["at"])) {
			found = r
		}
	}
	return found
}

// The current gate receipt for a candidate: a passed run at the grant's check revision.
func gateOf(c chefCall, candidate string) map[string]any {
	return latestFor(c.code, "gates", candidate, func(g map[string]any) bool {
		return g["outcome"] == "passed" && g["check_revision"] == c.binding.Managed.CheckRevision && g["kitchen"] == c.kitchen()
	})
}

func candidateRequest(c chefCall, input []byte, route string) (string, error) {
	var req struct {
		Operation string `json:"operation"`
		Candidate string `json:"candidate"`
	}
	if err := chefFields(input, &req, "operation", "candidate"); err != nil {
		return "", err
	}
	if req.Operation != c.op || !initCommitID.MatchString(req.Candidate) {
		return "", chefRefusal{"bad-request", route + " names its operation as the envelope does, and a full candidate commit", "Send the candidate a hand-in sealed event gives."}
	}
	return req.Candidate, nil
}

// run_gates {operation, candidate}: the gate policy at the grant's check revision, through the protected runner, on a
// clean copy of the sealed candidate. Accepted, then one final gates event with the receipt.
func chefRunGates(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	candidate, err := candidateRequest(c, input, "run_gates")
	if err != nil {
		return nil, err
	}
	return chefSlotWrite(ctx, c, "run_gates", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		if err := kitchenOn(c.code); err != nil {
			return nil, nil, err
		}
		h, err := handInOf(c.code, candidate)
		if err != nil {
			return nil, nil, err
		}
		id := sumOf(rec.ID)[:24]
		record := map[string]any{"gate": id, "operation": rec.ID, "candidate": candidate, "base": fmt.Sprint(h["base"]), "check_revision": c.binding.Managed.CheckRevision,
			"kitchen": c.kitchen(), "card": h["card"], "slice": h["slice"], "allocation": h["allocation"], "runner_digest": "", "at": nowText()}
		follows := ""
		if was := latestFor(c.code, "gates", candidate, func(g map[string]any) bool { return g["outcome"] == "interrupted" }); was != nil {
			follows = fmt.Sprint(was["run"])
			record["follows"] = follows
		}
		// The run starts before the receipt, so a host lost before or after it leaves a run the next call ends interrupted.
		job := runJob{Job: "gates", Op: rec.ID, Step: 1, Record: "gates/" + id, Fields: record, Event: event{Kind: "gates", Subject: candidate, Record: "gates/" + id, Final: true}}
		run, err := runStart(c.code, job, candidate, follows)
		if err != nil {
			return nil, nil, err
		}
		record["run"] = run.idx.Run
		reply := chefReply(c.op, rec.ID, "accepted", map[string]any{"receipt": map[string]string{"gate": "gates/" + id}})
		return reply, func() { gatesRun(context.WithoutCancel(ctx), c, job, run, h) }, nil
	})
}

// A gate run's record and its final gate event.
func gatesRun(ctx context.Context, c chefCall, job runJob, run *runHandle, h map[string]any) {
	candidate, record := h["candidate"].(string), job.Fields
	out := runOut{Run: run.idx.Run, h: run}
	outcome, why := func() (string, string) {
		// jstack keeps its own copy of the candidate's objects, from the bundle the seal kept.
		bundle := filepath.Join(cookRecords(c.code), "review", fmt.Sprint(h["allocation"]), "candidate.bundle")
		if _, err := initLandingRefRead(ctx, c.code, "fetch", "--no-tags", "-q", bundle, "refs/heads/slice/"+fmt.Sprint(h["slice"])+":refs/jstack/candidates/"+candidate); err != nil {
			return "blocked", "the candidate's objects could not be kept: " + err.Error()
		}
		dir, err := os.MkdirTemp("/private/tmp", "jstack-policy-")
		if err != nil {
			return "blocked", err.Error()
		}
		defer os.RemoveAll(dir)
		checks, tools, policy, err := gatePolicy(ctx, c.code, fmt.Sprint(record["check_revision"]), dir)
		if err != nil {
			return "blocked", err.Error()
		}
		record["policy_digest"] = policy
		out = runChecks(ctx, c, run, nil, candidate, tools, checks)
		record["runner_digest"], record["files"] = out.Runner, out.Files
		return out.Outcome, ""
	}()
	record["outcome"], record["reason"] = outcome, why
	if outcome == "failed" || outcome == "timed-out" {
		// The failure record: the gate record itself, charged to the card and slice.
		record["budget"] = "slice:" + fmt.Sprint(h["slice"])
	}
	sealRecord(record)
	crashPoint("gates-ran")
	out.end(c.code, job, record, outcome)
}

// get_review {candidate} reads only: the sealed candidate's pinned diff, every review's findings, its gate receipts
// and the verdict on its current gate receipt. Each is keyed to the candidate commit, so a replacement candidate
// inherits no evidence.
func chefGetReview(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Candidate string `json:"candidate"`
	}
	if err := chefFields(input, &req, "candidate"); err != nil {
		return nil, err
	}
	files, _ := filepath.Glob(filepath.Join(cookRecords(c.code), "review", "*", "handin.json"))
	var diff []byte
	sealed := false
	for _, f := range files {
		var h map[string]any
		if found, err := recordRead(f, &h); found && err == nil && h["candidate"] == req.Candidate {
			if diff, err = storedDiff(h, f); err != nil {
				return nil, err
			}
			sealed = true
			break
		}
	}
	if !sealed {
		return nil, chefRefusal{"no-candidate", req.Candidate + " is not a sealed candidate of this kitchen", "Name the candidate a hand-in sealed event gives."}
	}
	receipts := []map[string]any{}
	for _, g := range recordsOf(c.code, "gates") {
		if g["candidate"] == req.Candidate {
			receipts = append(receipts, g)
		}
	}
	findings := []map[string]any{}
	for _, r := range recordsOf(c.code, "reviews") {
		if r["candidate"] == req.Candidate {
			findings = append(findings, map[string]any{"review": "reviews/" + fmt.Sprint(r["allocation"]), "receipt": r["receipt"], "verdict": r["verdict"], "findings": r["findings"], "at": r["at"]})
		}
	}
	verdict := ""
	if gate := gateOf(c, req.Candidate); gate != nil {
		if r := latestFor(c.code, "reviews", req.Candidate, func(r map[string]any) bool { return r["receipt"] == gate["receipt"] }); r != nil {
			verdict = fmt.Sprint(r["verdict"])
		}
	}
	return chefDone("", "", map[string]any{"candidate": req.Candidate, "diff": string(diff), "findings": findings, "receipts": receipts, "verdict": verdict}), nil
}

// The latest review attempt of a candidate can be replaced only if no reviewer is live and none recorded a verdict.
// Both discovery and admission read this under the cook slots lock.
func reviewToRelaunch(code initCheckout, all []launchRecord, candidate string) (*launchRecord, error) {
	var latest *launchRecord
	for i := len(all) - 1; i >= 0; i-- {
		l := &all[i]
		if l.Review == nil || l.Review.Candidate != candidate {
			continue
		}
		var verdict json.RawMessage
		found, err := recordRead(filepath.Join(cookRecords(code), "reviews", l.Allocation+".json"), &verdict)
		if err != nil {
			return nil, err
		}
		if found {
			return nil, chefRefusal{"review-has-verdict", candidate + " already has a verdict", "Read the verdict, not a replacement review."}
		}
		if l.live() {
			return nil, chefRefusal{"review-active", candidate + " still has a reviewing cook", "Wait for that review to end."}
		}
		if latest == nil {
			latest = l
		}
	}
	return latest, nil
}

// The station still holds the seal and the slice has not given back its paths on landing.
func currentReviewStation(st stationRecord, res reservations) bool {
	return st.State == "sealed" && st.Candidate != "" && res.Slices[st.Slice].Allocation == st.Allocation && st.Allocation != ""
}

func reviewRelaunches(c chefCall, stations []stationRecord) ([]map[string]string, error) {
	out := []map[string]string{}
	res, err := reservationsRead(c.code)
	if err != nil {
		return nil, err
	}
	if !slices.ContainsFunc(stations, func(st stationRecord) bool { return currentReviewStation(st, res) }) {
		return out, nil
	}
	all, err := launchAll(c.code)
	if err != nil {
		return nil, err
	}
	for _, st := range stations {
		if !currentReviewStation(st, res) {
			continue
		}
		last, err := reviewToRelaunch(c.code, all, st.Candidate)
		if _, blocked := chefAsRefusal(err); blocked {
			continue
		}
		if err != nil {
			return nil, err
		}
		if last == nil || last.Review.Slice != st.Slice || last.Card != st.Card {
			continue
		}
		if last.Park != nil && last.Park.Operation == playPenStopKey(last.Kitchen, last.Allocation) {
			continue
		}
		if gate := gateOf(c, st.Candidate); gate != nil && gate["receipt"] == last.Review.Receipt {
			out = append(out, map[string]string{"allocation": last.Allocation, "candidate": st.Candidate, "card": st.Card})
		}
	}
	return out, nil
}

// request_review {operation, candidate, card}, with replaces naming the last allocation for a relaunch.
// Each attempt uses the one launch path, with a new reviewer identity in a read-only station at the candidate.
func chefRequestReview(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Operation string `json:"operation"`
		Candidate string `json:"candidate"`
		Card      string `json:"card"`
		Replaces  string `json:"replaces"`
	}
	if err := chefFields(input, &req, "operation", "candidate", "card"); err != nil {
		if err := chefFields(input, &req, "operation", "candidate", "card", "replaces"); err != nil {
			return nil, err
		}
		if !initAllocationID.MatchString(req.Replaces) {
			return nil, chefRefusal{"bad-request", "replaces must name a reviewing allocation", "Use the stopped allocation from line_check."}
		}
	}
	if req.Operation != c.op || !initCommitID.MatchString(req.Candidate) || !chefCard.MatchString(req.Card) {
		return nil, chefRefusal{"bad-request", "request_review names its operation as the envelope does, a full candidate commit and its card", "Send the candidate a gates passed event gives."}
	}
	return chefSlotWrite(ctx, c, "request_review", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		l, err := reviewAdmit(ctx, c, rec.ID, req.Candidate, req.Card, req.Replaces)
		if err != nil {
			return nil, nil, err
		}
		reply := chefReply(c.op, rec.ID, "accepted", map[string]any{"receipt": map[string]string{"allocation": l.Allocation, "station": l.Station}})
		return reply, func() { reviewPrepare(ctx, c.host, c.code, l) }, nil
	})
}

func reviewAdmit(ctx context.Context, c chefCall, op, candidate, card, replaces string) (launchRecord, error) {
	if err := kitchenOn(c.code); err != nil {
		return launchRecord{}, err
	}
	h, err := handInOf(c.code, candidate)
	if err != nil {
		return launchRecord{}, err
	}
	if h["card"] != card {
		return launchRecord{}, chefRefusal{"bad-request", candidate + " is " + fmt.Sprint(h["card"]) + "'s candidate, not " + card + "'s", "Name the card its hand-in names."}
	}
	gate := gateOf(c, candidate)
	if gate == nil {
		return launchRecord{}, chefRefusal{"no-gate-receipt", candidate + " has no passed gate run at the grant's check revision", "Run the gates first."}
	}
	report, err := chefReadReport(ctx, c)
	if err != nil {
		return launchRecord{}, err
	}
	if len(report.Problems) > 0 {
		return launchRecord{}, report.Problems[0]
	}
	all, err := launchAll(c.code)
	if err != nil {
		return launchRecord{}, err
	}
	if replaces != "" {
		st, found, err := stationRead(c.code, fmt.Sprint(h["slice"]))
		if err != nil {
			return launchRecord{}, err
		}
		res, err := reservationsRead(c.code)
		if err != nil {
			return launchRecord{}, err
		}
		if !found || !currentReviewStation(st, res) || st.Candidate != candidate || st.Allocation != h["allocation"] {
			return launchRecord{}, chefRefusal{"stale-candidate", candidate + " is no longer the slice's sealed, unlanded candidate", "Use the current hand-in."}
		}
		last, err := reviewToRelaunch(c.code, all, candidate)
		if err != nil {
			return launchRecord{}, err
		}
		if last == nil || last.Allocation != replaces || last.Review.Slice != st.Slice || last.Card != card || last.Review.Receipt != gate["receipt"] {
			return launchRecord{}, chefRefusal{"stale-review", replaces + " is not the last review attempt on the candidate's current gate receipt", "Read line_check again."}
		}
	}
	live, lineage := 0, []string{}
	for _, l := range all {
		if l.live() {
			live++
		}
		if l.Role == "" && sliceKey(l.Card, l.Slice) == h["slice"] {
			lineage = append(lineage, l.Allocation)
		}
	}
	if live >= *report.CookLimit {
		return launchRecord{}, chefRefusal{"cook-limit", fmt.Sprintf("The kitchen runs %d cooks, its limit", live), "Wait for a cook to stop."}
	}
	allocation := newAllocation()
	writer, _, _ := launchRead(c.code, fmt.Sprint(h["allocation"]))
	patch, err := storedDiff(h, filepath.Join(cookRecords(c.code), "review", fmt.Sprint(h["allocation"]), "handin.json"))
	if err != nil {
		return launchRecord{}, err
	}
	if len(patch) > 64<<10 {
		patch = append(patch[:64<<10], "\n[the diff goes on; read the files in the station]\n"...)
	}
	brief := "# Review " + card + "\n\nYou review one sealed candidate, " + candidate + ", in a read-only station at it. Read the diff and the files it touches, " +
		"then call verdict once: passed when the change does what the brief below asks and nothing else, issues with findings when it does not.\n\n" +
		"## The writer's brief\n\n" + writer.Brief + "\n\n## The gate receipt\n\n" + fmt.Sprint(gate["receipt"]) + ", " + fmt.Sprint(gate["outcome"]) +
		" at check revision " + fmt.Sprint(gate["check_revision"]) + ".\n\n## The sealed diff from " + fmt.Sprint(h["base"]) + "\n\n```diff\n" + string(patch) + "```\n"
	model := ""
	if report.CookModel != nil {
		model = *report.CookModel
	}
	l := launchRecord{Allocation: allocation, Operation: op, Kitchen: c.kitchen(), Card: card, Title: "Review " + card, Holder: "reviewer-" + strings.ToLower(card),
		Station: stationPath(c.code, "review-"+allocation), Base: candidate, Brief: brief, Actor: c.actor, Model: model, Role: "review",
		Review: &launchReview{Candidate: candidate, Base: fmt.Sprint(h["base"]), Receipt: fmt.Sprint(gate["receipt"]), CheckRevision: fmt.Sprint(gate["check_revision"]),
			Slice: fmt.Sprint(h["slice"]), Lineage: lineage, Follows: replaces}}
	if err := launchMove(c.code, &l, "admitted", 1, event{Kind: "launch", Subject: l.Allocation, Outcome: "started", Record: "launches/" + l.Allocation}); err != nil {
		return launchRecord{}, err
	}
	return l, nil
}

// The review station: a standalone repository holding only the candidate, checked out clean, then the pane.
func reviewPrepare(ctx context.Context, host initHost, code initCheckout, l launchRecord) {
	fail := func(why string) { launchUndo(ctx, code, &l, why) }
	if err := os.MkdirAll(l.Station, 0700); err != nil {
		fail(err.Error())
		return
	}
	for _, args := range [][]string{{"init", "-q"}, {"fetch", "-q", "--no-tags", "--depth=1", "file://" + code.Common, "refs/jstack/candidates/" + l.Review.Candidate}, {"checkout", "-q", "--detach", l.Review.Candidate}} {
		if _, err := stationRun(ctx, l.Station, args...); err != nil {
			fail("the review station could not be prepared: " + err.Error())
			return
		}
	}
	if err := launchMove(code, &l, "prepared", 2); err != nil {
		fail(err.Error())
		return
	}
	if err := launchPane(ctx, host, code, l); err != nil {
		fail(err.Error())
	}
}

// land {operation, candidate}: the exact reviewed candidate onto main by compare-and-swap from its base, the main
// checkout's files with it, the landing recorded and the check on main committed as pending. The card moves to Review
// once every slice it lists has landed. After the answer, the check on main runs.
func chefLand(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	candidate, err := candidateRequest(c, input, "land")
	if err != nil {
		return nil, err
	}
	return chefSlotWrite(ctx, c, "land", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		if err := kitchenOn(c.code); err != nil {
			return nil, nil, err
		}
		h, err := handInOf(c.code, candidate)
		if err != nil {
			return nil, nil, err
		}
		gate := gateOf(c, candidate)
		if gate == nil {
			return nil, nil, chefRefusal{"no-gate-receipt", candidate + " has no passed gate run at the grant's check revision", "Run the gates first."}
		}
		review := latestFor(c.code, "reviews", candidate, func(r map[string]any) bool { return r["receipt"] == gate["receipt"] })
		if review == nil || review["verdict"] != "passed" {
			return nil, nil, chefRefusal{"no-review", candidate + " has no passed review on its current gate receipt", "Request a review."}
		}
		// R-JSTK-41: nothing lands while the check on main is pending, and while it holds only the hold's fix slice.
		if now := mainNow(c.code, ""); now["state"] == "pending" {
			return nil, nil, chefRefusal{"main-check-pending", "The check on main for " + fmt.Sprint(now["commit"]) + " is still pending", "Wait for its main-check event."}
		} else if now["state"] == "hold" && now["slice"] != h["slice"] {
			return nil, nil, chefRefusal{"hold", "Main is on hold after its check failed at " + fmt.Sprint(now["commit"]) + ", and only slice " + fmt.Sprint(now["slice"]) + "'s fix lands", "Land the hold's fix first."}
		}
		ref := c.binding.Binding.IntegrationRef
		base := fmt.Sprint(h["base"])
		main, err := initLandingRefRead(ctx, c.code, "rev-parse", "--verify", "-q", ref+"^{commit}")
		if err != nil {
			return nil, nil, err
		}
		if strings.TrimSpace(main) != base {
			return nil, nil, chefRefusal{"main-moved", "Main is at " + strings.TrimSpace(main) + ", not the candidate's base " + base, "Open a new cook for the slice on today's main."}
		}
		// The checkout must be on main to follow it, and able to follow before main moves: the dry run fails when a
		// touched path has unsaved or untracked changes, and changes nothing.
		if err := initCheckLandingCheckoutBranch(ctx, c.code, ref); err != nil {
			return nil, nil, chefRefusal{"not-on-main", "The main checkout is not on " + ref + ": " + err.Error(), "Check out " + ref + " in the main checkout, then land again."}
		}
		if _, err := initLandingRefRead(ctx, c.code, "read-tree", "-n", "-m", "-u", base, candidate); err != nil {
			return nil, nil, chefRefusal{"unsaved-changes", "A path this landing touches has unsaved changes in the main checkout: " + err.Error(), "Commit, move or remove those changes, then land again."}
		}
		if _, err := initLandingRefRead(ctx, c.code, "update-ref", "-m", "jstack land "+rec.ID, ref, candidate, base); err != nil {
			return nil, nil, fmt.Errorf("the compare-and-swap of %s failed: %w", ref, err)
		}
		crashPoint("land-swapped")
		if _, err := initLandingRefRead(ctx, c.code, "read-tree", "-m", "-u", base, candidate); err != nil {
			return nil, nil, fmt.Errorf("main moved to %s, but its checkout's files could not follow: %w", candidate, err)
		}
		return landed(ctx, c, rec.ID, h, gate, review, candidate, base, []string{})
	})
}

// A landing past its compare-and-swap, written once whether it ran straight through or is recovered: the landing
// record naming any touched path left edited, the slice's paths given back, the pending check on main, and the card's
// move. After the answer, the check on main runs in a host of its own, so the landing's caller does not wait on it.
func landed(ctx context.Context, c chefCall, op string, h, gate, review map[string]any, candidate, base string, edited []string) (json.RawMessage, func(), error) {
	id := sumOf(op)[:24]
	landing := map[string]any{"landing": id, "operation": op, "before": base, "after": candidate, "candidate": candidate, "review": review["review"],
		"receipt": gate["receipt"], "card": h["card"], "slice": h["slice"], "edited": edited, "at": nowText()}
	file := filepath.Join(cookRecords(c.code), "landings", id+".json")
	var was map[string]any
	if found, err := recordRead(file, &was); err != nil {
		return nil, nil, err
	} else if found {
		landing = was
	} else if err := recordCommit(c.code, op, 1, file, landing, event{Kind: "landing", Subject: candidate, Outcome: "landed", Record: "landings/" + id, Final: true}); err != nil {
		return nil, nil, err
	}
	// The landed slice gives its paths back; a correction after landing takes them again like any launch (R-JSTK-47).
	res, err := reservationsRead(c.code)
	if err != nil {
		return nil, nil, err
	}
	if key := fmt.Sprint(h["slice"]); res.Slices[key].Allocation != "" {
		delete(res.Slices, key)
		if err := recordCommit(c.code, op, 1, reservationsFile(c.code), res); err != nil {
			return nil, nil, err
		}
	}
	if found, err := recordRead(mainCheckFile(c.code, id), &was); err != nil {
		return nil, nil, err
	} else if !found {
		check := map[string]any{"landing": id, "commit": candidate, "state": "pending", "since": nowText()}
		if err := recordCommit(c.code, op, 2, mainCheckFile(c.code, id), check,
			event{Kind: "main-check", Subject: candidate, Outcome: "pending", Record: "main-checks/" + id}); err != nil {
			return nil, nil, err
		}
	}
	if err := landedCard(ctx, c, op, fmt.Sprint(h["card"])); err != nil {
		return nil, nil, err
	}
	reply := chefDone(c.op, op, map[string]any{"landed": candidate, "main_check": id, "edited": landing["edited"]})
	return reply, func() { mainCheckStart(c, op, id, candidate) }, nil
}

// A landing that stopped before its receipt (R-JSTK-26). Only its reflog entry proves its compare-and-swap
// ran. Without one, nothing is written: main still at the candidate's base means nothing changed, and main anywhere
// else, even at the candidate by the chef's own Git, is main-moved. With one, each touched path whose file still holds
// main's old content, or already the candidate's, follows the candidate; an edited one is left as it is and named.
// Recovery holds the cook slots lock, so another landing cannot run while recovery is in progress.
func landRecovered(ctx context.Context, c chefCall, op string, rec *opRecord) (json.RawMessage, func(), error) {
	var req struct{ Candidate string }
	if err := json.Unmarshal(rec.Request, &req); err != nil {
		return nil, nil, err
	}
	h, err := handInOf(c.code, req.Candidate)
	if err != nil {
		return nil, nil, err
	}
	ref, base := c.binding.Binding.IntegrationRef, fmt.Sprint(h["base"])
	git := func(args ...string) string {
		out, _ := initLandingRefRead(ctx, c.code, args...)
		return strings.TrimSpace(out)
	}
	swapped := false
	for _, line := range strings.Split(git("reflog", "show", "--format=%H %gs", ref), "\n") {
		swapped = swapped || line == req.Candidate+" jstack land "+op
	}
	if !swapped {
		if main := git("rev-parse", "--verify", "-q", ref+"^{commit}"); main != base {
			return chefRefused(c.op, op, chefRefusal{"main-moved", "Main is at " + main + ", not the candidate's base " + base + ", and this landing never moved it", "Open a new cook for the slice on today's main."}), nil, nil
		}
		return nil, nil, nil
	}
	gate := gateOf(c, req.Candidate)
	review := latestFor(c.code, "reviews", req.Candidate, func(r map[string]any) bool { return gate != nil && r["receipt"] == gate["receipt"] })
	if gate == nil || review == nil {
		return nil, nil, fmt.Errorf("landing %s moved main to %s, but its gate receipt or review is gone", op, req.Candidate)
	}
	edited := []string{}
	touched := strings.FieldsFunc(git("diff-tree", "-r", "-z", "--name-only", "--no-renames", base, req.Candidate), func(r rune) bool { return r == 0 })
	if len(touched) > 0 {
		if _, err := initLandingRefRead(ctx, c.code, append([]string{"reset", "-q", req.Candidate, "--"}, touched...)...); err != nil {
			return nil, nil, err
		}
	}
	for _, p := range touched {
		now := ""
		if _, err := os.Lstat(filepath.Join(c.code.Root, p)); err == nil {
			now = git("hash-object", "--", p)
		}
		before, after := git("rev-parse", "--verify", "-q", base+":"+p), git("rev-parse", "--verify", "-q", req.Candidate+":"+p)
		switch {
		case now == after:
		case now != before:
			edited = append(edited, p)
		case after == "":
			if err := os.Remove(filepath.Join(c.code.Root, p)); err != nil {
				return nil, nil, err
			}
		default:
			if _, err := initLandingRefRead(ctx, c.code, "checkout-index", "-f", "--", p); err != nil {
				return nil, nil, err
			}
		}
	}
	return landed(ctx, c, op, h, gate, review, req.Candidate, base, edited)
}

func mainCheckFile(code initCheckout, landing string) string {
	return filepath.Join(cookRecords(code), "main-checks", landing+".json")
}

// Once every slice the card lists has landed, the card moves from Doing to Review.
func landedCard(ctx context.Context, c chefCall, op, id string) error {
	card, err := cardNow(ctx, c, id)
	if err != nil || card.Lane != "doing" || !allLanded(c.code, card) {
		return err
	}
	_, err = plansBrokerWrite(ctx, c.host, c.code, c.binding, op, 3, "chef", "Chiperus", card.ID, "", []any{map[string]any{"do": "move", "to": "review"}}, c.now)
	return err
}

func cardNow(ctx context.Context, c chefCall, id string) (boardCard, error) {
	dest, err := chefPlans(ctx, c)
	if err != nil {
		return boardCard{}, err
	}
	tip, err := chefTip(ctx, dest)
	if err != nil {
		return boardCard{}, err
	}
	cards, err := boardCards(ctx, c.host, dest.Plans, c.binding.Binding.Namespace, tip)
	if err != nil {
		return boardCard{}, err
	}
	i := slices.IndexFunc(cards, func(x boardCard) bool { return x.ID == id })
	if i < 0 {
		return boardCard{}, chefRefusal{"no-card", id + " is not a card in this kitchen's plans", "Read the board again."}
	}
	return cards[i], nil
}

// The landing key for each slice the card lists.
func allLanded(code initCheckout, card boardCard) bool {
	keys := []string{card.ID}
	if len(card.Slices) > 0 {
		keys = keys[:0]
		for _, s := range card.Slices {
			keys = append(keys, sliceKey(card.ID, s.ID))
		}
	}
	landed := recordsOf(code, "landings")
	for _, k := range keys {
		if !slices.ContainsFunc(landed, func(l map[string]any) bool { return l["slice"] == k }) {
			return false
		}
	}
	return true
}

// The commit that holds every landing of the card: the latest landed one.
func cardCommit(code initCheckout, card string) string {
	commit, at := "", ""
	for _, l := range recordsOf(code, "landings") {
		if l["card"] == card && fmt.Sprint(l["at"]) > at {
			commit, at = fmt.Sprint(l["after"]), fmt.Sprint(l["at"])
		}
	}
	return commit
}

// The check on main now: the latest landing's but except's, pending, hold or green, or nil before any landing.
func mainNow(code initCheckout, except string) map[string]any {
	var now map[string]any
	var at time.Time
	for _, m := range recordsOf(code, "main-checks") {
		if t, _ := time.Parse(time.RFC3339Nano, fmt.Sprint(m["since"])); m["landing"] != except && (now == nil || t.After(at)) {
			now, at = m, t
		}
	}
	return now
}

// The check on main: the gate policy at the landed commit, its state green or hold. A hold is a failure record naming
// the failing run, the landed commit, the last green commit and the landing's slice. A hold already on keeps its
// budget key with the new failure, so its fix's corrections share it. A run that ends interrupted or stopped leaves
// the state pending for the next host call to start again (mainCheckResume), and three such runs make a hold naming
// them (R-JSTK-41). One host runs a landing's check at a time, and only while it is pending.
func mainCheck(ctx context.Context, c chefCall, op, landing, commit string) {
	lock := mainCheckLock(c.code, landing)
	if lock == nil {
		return
	}
	defer lock.Close()
	check := map[string]any{}
	if _, err := recordRead(mainCheckFile(c.code, landing), &check); err != nil || check["state"] != "pending" {
		return
	}
	before := mainNow(c.code, landing)
	runs := mainCheckRuns(c.code, commit)
	state, run, why := "hold", "", ""
	// The check on main writes its own record, which landing made pending: a lost run of it ends with a run event.
	job := runJob{Job: "main-check", Op: op, Step: 4}
	var out runOut
	if len(runs) >= 3 {
		run, why = runs[len(runs)-1], "three runs of the check on main did not finish"
	} else if dir, err := os.MkdirTemp("/private/tmp", "jstack-policy-"); err != nil {
		why = err.Error()
	} else {
		defer os.RemoveAll(dir)
		if checks, tools, _, err := gatePolicy(ctx, c.code, c.binding.Managed.CheckRevision, dir); err != nil {
			why = err.Error()
		} else {
			follows := ""
			if len(runs) > 0 {
				follows = runs[len(runs)-1]
			}
			h, err := runStart(c.code, job, commit, follows)
			crashPoint("main-check-started")
			out = runChecks(ctx, c, h, err, commit, tools, checks)
			if out.Run != "" {
				runs = append(runs, out.Run)
			}
			switch {
			case out.Outcome == "passed":
				state, run = "green", out.Run
			case out.Outcome != "stopped":
				run, why = out.Run, "the gate policy "+out.Outcome+" on main"
			case len(runs) < 3:
				state = "pending"
			default:
				run, why = out.Run, "three runs of the check on main did not finish"
			}
		}
	}
	defer out.end(c.code, job, nil, state)
	if state == "pending" {
		return
	}
	check["state"], check["run"], check["runs"], check["reason"], check["at"] = state, run, runs, why, nowText()
	if state == "hold" {
		var l map[string]any
		recordRead(filepath.Join(cookRecords(c.code), "landings", landing+".json"), &l)
		check["card"], check["slice"], check["budget"], check["last_green"] = l["card"], l["slice"], "hold:"+landing, ""
		switch before["state"] {
		case "green":
			check["last_green"] = before["commit"]
		case "hold":
			// Only the hold's fix landed since, so the hold carries on, with its last green and its budget key.
			check["last_green"], check["budget"] = before["last_green"], before["budget"]
		}
	}
	recordCommit(c.code, op, 4, mainCheckFile(c.code, landing), check,
		event{Kind: "main-check", Subject: commit, Outcome: state, Record: "main-checks/" + landing, Final: true})
}

// The lock in running/ a host holds while it runs a landing's check on main, taken without waiting, or nil when
// another host holds it.
func mainCheckLock(code initCheckout, landing string) *os.File {
	if os.MkdirAll(runningDir(code), 0700) != nil {
		return nil
	}
	f, err := os.OpenFile(filepath.Join(runningDir(code), "main-check-"+landing+".lock"), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil
	}
	if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		f.Close()
		return nil
	}
	return f
}

// The runs of the check on main on commit, oldest first. While its state is pending, none of them finished.
func mainCheckRuns(code initCheckout, commit string) []string {
	type run struct {
		name string
		at   time.Time
	}
	var runs []run
	files, _ := filepath.Glob(filepath.Join(cookRecords(code), "runs", "main-check", "*", "run.json"))
	for _, f := range files {
		var r map[string]any
		if found, err := recordRead(f, &r); found && err == nil && r["commit"] == commit {
			at, _ := time.Parse(time.RFC3339Nano, fmt.Sprint(r["started"]))
			runs = append(runs, run{fmt.Sprint(r["run"]), at})
		}
	}
	slices.SortFunc(runs, func(a, b run) int { return a.at.Compare(b.at) })
	names := make([]string, len(runs))
	for i, r := range runs {
		names[i] = r.name
	}
	return names
}

// Starts the check on main in its own host and process group, which outlives the landing's reply: a pending check
// cannot wait for a request (R-JSTK-41). It runs under the caller's authority.
func mainCheckStart(c chefCall, op, landing, commit string) {
	authority, _ := json.Marshal(c.actor)
	cmd := exec.Command(c.host.Executable, "__main-check", c.code.Root, op, landing, commit, string(authority))
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if cmd.Start() == nil {
		cmd.Process.Release()
	}
}

// R-JSTK-41: a pending check on main that no host is running starts again at the next host call, as its landing's
// operation. Its host's own lock keeps a second start from running it twice.
func mainCheckResume(c chefCall) {
	now := mainNow(c.code, "")
	if now == nil || now["state"] != "pending" {
		return
	}
	landing := fmt.Sprint(now["landing"])
	lock := mainCheckLock(c.code, landing)
	if lock == nil {
		return
	}
	lock.Close()
	var l map[string]any
	if found, err := recordRead(filepath.Join(cookRecords(c.code), "landings", landing+".json"), &l); found && err == nil {
		mainCheckStart(c, fmt.Sprint(l["operation"]), landing, fmt.Sprint(now["commit"]))
	}
}

// `jstack __main-check ROOT OPERATION LANDING COMMIT AUTHORITY`: the check on main a landing, or a later host call,
// started under the actor authority that call was admitted with.
func runMainCheck(host initHost, root, op, landing, commit, authority string) int {
	ctx := context.Background()
	account := filepath.Dir(host.Grants)
	code, err := chefInstallation(host, root)
	var b *bindingFile
	var rec *opRecord
	if err == nil {
		b, err = kitchenResolve(ctx, code, account)
	}
	if err == nil {
		rec, err = opRead(opKitchenDir(code), op)
	}
	if err == nil && rec == nil {
		err = errors.New("no landing operation " + op)
	}
	c := chefCall{host: host, code: code, account: account, binding: b}
	if err == nil {
		err = json.Unmarshal([]byte(authority), &c.actor)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "jstack __main-check:", err)
		return 2
	}
	mainCheck(ctx, c, op, landing, commit)
	return 0
}

// request_repair {operation, failure}: one correction against a failure record jstack wrote, a fresh writing cook on
// the failed slice's sealed station. Its brief is the slice's own, with what failed. jstack charges at most two
// corrections per budget key, each once its launch is confirmed. A station whose base is no longer main merges main
// first, so a hold's fix is a candidate on the main the hold is on.
func chefRequestRepair(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Operation string `json:"operation"`
		Failure   string `json:"failure"`
	}
	if err := chefFields(input, &req, "operation", "failure"); err != nil {
		return nil, err
	}
	top, name, _ := strings.Cut(req.Failure, "/")
	if req.Operation != c.op || !slices.Contains([]string{"gates", "reviews", "main-checks"}, top) || !initStationName.MatchString(name) {
		return nil, chefRefusal{"bad-request", "request_repair names its operation as the envelope does, and a failure record an event names", "Name the record of a failed gates, verdict or main-check event."}
	}
	return chefSlotWrite(ctx, c, "request_repair", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		if err := kitchenOn(c.code); err != nil {
			return nil, nil, err
		}
		var failure map[string]any
		if found, err := recordRead(filepath.Join(cookRecords(c.code), top, name+".json"), &failure); err != nil {
			return nil, nil, err
		} else if !found || failure["budget"] == nil {
			return nil, nil, chefRefusal{"not-a-failure", req.Failure + " is not a failure record of this kitchen", "Name the record of a failed gates, verdict or main-check event."}
		}
		budget, key := fmt.Sprint(failure["budget"]), fmt.Sprint(failure["slice"])
		all, err := launchAll(c.code)
		if err != nil {
			return nil, nil, err
		}
		var last *launchRecord
		charged := 0
		for i := range all {
			if all[i].Repair == budget && slices.ContainsFunc(all[i].History, func(s launchStep) bool { return s.State == "confirmed" }) {
				charged++
			}
			if all[i].Role == "" && sliceKey(all[i].Card, all[i].Slice) == key {
				last = &all[i]
			}
		}
		if charged >= 2 {
			return nil, nil, chefRefusal{"repair-budget", "Budget key " + budget + " has had its two corrections", "Tell the chef: this approach has stopped."}
		}
		if last == nil {
			return nil, nil, chefRefusal{"no-station", "Slice " + key + " has no station", "Tell the chef about it."}
		}
		if last.live() || !groupGone(last.Identity) {
			return nil, nil, chefRefusal{"not-stopped", "Slice " + key + "'s cook is not proved stopped", "Wait for its launch stopped event."}
		}
		st, _, err := stationRead(c.code, key)
		if err != nil {
			return nil, nil, err
		}
		if st.State != "sealed" {
			return nil, nil, chefRefusal{"not-resumable", "Slice " + key + "'s station is " + st.State + ", not sealed", "Tell the chef about it."}
		}
		merge, err := mainToMerge(ctx, c, key, st.Base)
		if err != nil {
			return nil, nil, err
		}
		dest, err := chefPlans(ctx, c)
		if err != nil {
			return nil, nil, err
		}
		tip, err := chefTip(ctx, dest)
		if err != nil {
			return nil, nil, err
		}
		_, version, err := plansCardAt(ctx, dest.Plans, c.binding.Binding.Namespace, tip, last.Card)
		if err != nil {
			return nil, nil, err
		}
		what := fmt.Sprint(failure["reason"])
		if top == "reviews" {
			findings, _ := json.Marshal(failure["findings"])
			what = "the review found issues: " + string(findings)
		}
		words, _, _ := strings.Cut(launchWords(last.Brief), "\n\n## Correction\n\n")
		words += "\n\n## Correction\n\nKeep the slice's approach and fix only what failed. " + req.Failure + " failed: " + what
		l, err := launchAdmit(ctx, c, rec.ID, openRequest{req.Operation, last.Card, version, last.Slice, "", words, last.Check.ID, last.Holder}, last.Allocation, merge, budget)
		if err != nil {
			return nil, nil, err
		}
		reply := chefReply(c.op, rec.ID, "accepted", map[string]any{"receipt": map[string]string{"allocation": l.Allocation, "station": l.Station, "holder": l.Holder, "budget": budget}})
		return reply, func() { launchPrepare(ctx, c.host, c.code, c.binding, l) }, nil
	})
}

// verify_card {operation, card}: every command check on a card in Review, through the protected runner, on a clean
// copy of the commit that holds all its slices. Each pass is the card's verified item, written as jstack's taster.
func chefVerifyCard(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Operation string `json:"operation"`
		Card      string `json:"card"`
	}
	if err := chefFields(input, &req, "operation", "card"); err != nil {
		return nil, err
	}
	if req.Operation != c.op || !chefCard.MatchString(req.Card) {
		return nil, chefRefusal{"bad-request", "verify_card names its operation as the envelope does, and a card", "Send the card a card event names."}
	}
	var commit, revision string
	pinBundle := func() error {
		if c.binding.Managed == nil {
			return chefRefusal{"no-scope", "The binding names no check revision", "Ask the chef for a grant that names the approved check revision."}
		}
		revision = c.binding.Managed.CheckRevision
		commit = cardCommit(c.code, req.Card)
		if commit == "" {
			return nil
		}
		// Card commands run from the landed checkout. Its wrapper must be the one the grant approved.
		approved, approveErr := initLandingRefRead(ctx, c.code, "ls-tree", revision, "--", "jstack-checks")
		candidate, candidateErr := initLandingRefRead(ctx, c.code, "ls-tree", commit, "--", "jstack-checks")
		if approveErr != nil || candidateErr != nil || candidate != approved {
			return chefRefusal{"check-bundle-changed", "Cannot prove jstack-checks at " + commit + " matches check revision " + revision,
				"Restore the approved jstack-checks tree or ask the chef to approve the new check revision."}
		}
		return nil
	}
	return chefSlotWrite(ctx, c, "verify_card", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		ctx := context.WithoutCancel(ctx)
		card, err := cardNow(ctx, c, req.Card)
		if err != nil {
			return nil, nil, err
		}
		if card.Lane != "review" || !allLanded(c.code, card) {
			return nil, nil, chefRefusal{"not-in-review", req.Card + " is in " + card.Lane + " or has a slice not landed", "Verify a card once its landing moves it to Review."}
		}
		list, err := checkListAt(ctx, c.code, revision)
		if err != nil {
			return nil, nil, err
		}
		// A card check that is no valid command entry fails the verification: a look has no pass yet.
		var checks []runCheck
		var unrun []runResult
		for _, ch := range card.Checks {
			if e, ok := list.Valid[ch.ID]; ok && len(e.Run) > 0 {
				checks = append(checks, runCheck{ID: ch.ID, Item: ch.Item, Run: e.Run})
			} else {
				unrun = append(unrun, runResult{runCheck{ID: ch.ID, Item: ch.Item}, -1, "failed", ch.ID + " is no command check in the check list at its revision"})
			}
		}
		for _, item := range card.Unnamed {
			unrun = append(unrun, runResult{runCheck{ID: item}, -1, "failed", "command check " + item + " names no entry in the check list"})
		}
		id := sumOf(rec.ID)[:24]
		verification := map[string]any{"verification": id, "card": req.Card, "commit": commit, "check_revision": revision, "passed": true, "results": []runResult{}, "at": nowText()}
		if len(checks) == 0 && len(unrun) == 0 {
			return chefDone(c.op, rec.ID, verification), nil, nil
		}
		outcome, results := "passed", []runResult{}
		if len(checks) > 0 {
			// Verification writes its own record, with an event per check: a lost run of it ends with a run event.
			job := runJob{Job: "verify", Op: rec.ID, Step: 2}
			out := protectedRun(ctx, c, job, commit, "", "", checks)
			defer out.end(c.code, job, nil, out.Outcome)
			outcome, results = out.Outcome, out.Results
			verification["run"], verification["files"] = out.Run, out.Files
		}
		if len(unrun) > 0 {
			results = append(results, unrun...)
			if outcome == "passed" {
				outcome = "failed"
			}
		}
		verification["results"], verification["passed"] = results, outcome == "passed"
		var verdicts []any
		for _, r := range results {
			if r.Outcome == "passed" && r.Item != "" {
				verdicts = append(verdicts, map[string]any{"do": "verify", "item": r.Item, "result": "pass", "note": "its command passed at " + commit[:12] + ", which a review passed"})
			}
		}
		if outcome == "passed" && len(verdicts) > 0 {
			if _, err := plansBrokerWrite(ctx, c.host, c.code, c.binding, rec.ID, 1, "agent", "jstack", req.Card, "", verdicts, c.now); err != nil {
				return nil, nil, err
			}
		}
		var events []event
		for i, r := range results {
			events = append(events, event{Kind: "check", Subject: req.Card, Outcome: r.Outcome, Record: "verifications/" + id, Final: i == len(results)-1})
		}
		if err := recordCommit(c.code, rec.ID, 2, filepath.Join(cookRecords(c.code), "verifications", id+".json"), verification, events...); err != nil {
			return nil, nil, err
		}
		return chefDone(c.op, rec.ID, verification), nil, nil
	}, pinBundle)
}

// A move at level 3 needs its evidence: to Review, a landing for every slice; to Done, every slice landed and a
// passed verification at the commit that holds them, under the grant's current check revision.
func moveEvidence(code initCheckout, revision string, card boardCard, to string) error {
	switch to {
	case "review":
		if !allLanded(code, card) {
			return chefRefusal{"no-landing", card.ID + " has a slice with no landing", "Land every slice first."}
		}
	case "done":
		if !allLanded(code, card) {
			return chefRefusal{"no-landing", card.ID + " has a slice with no landing", "Land every slice, then verify the card again."}
		}
		commit := cardCommit(code, card.ID)
		for _, v := range recordsOf(code, "verifications") {
			if v["card"] == card.ID && v["passed"] == true && v["commit"] == commit && commit != "" && v["check_revision"] == revision {
				return nil
			}
		}
		return chefRefusal{"no-verification", card.ID + " has no passed verification at the commit that holds its slices", "Verify the card with verify_card."}
	default:
		return chefRefusal{"bad-request", "Chiperus moves a card only to review or done", "Name review or done."}
	}
	return nil
}

// From level 3 the chef's own plans write, the display's, moves a card to Done only with a current card verification
// key (R-JSTK-15), as Chiperus's card_edit does: otherwise it is refused naming the missing evidence, and nothing is written.
func displayDone(w plansWriter, e chefEnvelopeSigned, plans initCheckout, b *bindingFile, tip string) error {
	var req plansWriteRequest
	if jstackLevel < 3 || json.Unmarshal(e.Request, &req) != nil {
		return nil
	}
	revision := ""
	if b.Managed != nil {
		revision = b.Managed.CheckRevision
	}
	var cards []boardCard
	for _, m := range req.Mutations {
		var id string
		if m.Kind != "card" || json.Unmarshal(m.Card, &id) != nil {
			continue
		}
		for _, a := range m.Actions {
			var move struct{ Do, To string }
			if json.Unmarshal(a, &move) != nil || move.Do != "move" || move.To != "done" {
				continue
			}
			if cards == nil {
				var err error
				if cards, err = boardCards(w.place.ctx, w.place.host, plans, b.Binding.Namespace, tip); err != nil {
					return err
				}
			}
			if i := slices.IndexFunc(cards, func(c boardCard) bool { return c.ID == id }); i >= 0 {
				if err := moveEvidence(w.place.code, revision, cards[i], "done"); err != nil {
					return asRefusal(err)
				}
			}
		}
	}
	return nil
}
