package main

// Level 3: gates, review and landing (specifications/jstack/api-contract.md, "Level 3"). A sealed candidate goes
// through the gate policy, then a reviewing cook, then lands on main by compare-and-swap; a card in Review is verified
// at the commit that holds its slices, and only then moves to Done.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// The level 3 routes, served only by a broker at level 3 or above.
var chefLevel3Routes = map[string]func(context.Context, chefCall, []byte) (json.RawMessage, error){
	"run_gates":      chefRunGates,
	"request_review": chefRequestReview,
	"get_review":     chefGetReview,
	"land":           chefLand,
	"verify_card":    chefVerifyCard,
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
// the check on main and verification each run under context.WithoutCancel.
const runLimit = 5 * time.Minute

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

// One protected run: a clean copy of commit from the kitchen's objects, each check run in it in order under the
// runner's profile, and the run kept in its own folder under runs/<job>. A check whose first word is not a path runs
// from tools. It answers the run's folder under the records, its outcome, its results and the runner's digest.
func protectedRun(ctx context.Context, c chefCall, job, commit, tools string, checks []runCheck) (string, string, []runResult, string) {
	code := c.code
	at := time.Now().UTC()
	run := filepath.Join("runs", job, at.Format("20060102T150405Z")+"_"+newAllocation())
	results := []runResult{}
	outcome, runner := "passed", ""
	fail := func(why string) {
		outcome = "blocked"
		results = append(results, runResult{runCheck{ID: "copy"}, -1, "blocked", why})
	}
	if dir, err := os.MkdirTemp("/private/tmp", "jstack-run-"); err != nil {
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
		if outcome == "passed" {
			if profile, runner, err = runnerProfile(ctx, c.host, code, work, scratch, tools); err != nil {
				fail(err.Error())
			}
		}
		for _, ch := range checks {
			if outcome == "blocked" {
				break
			}
			argv := slices.Clone(ch.Run)
			if !filepath.IsAbs(argv[0]) && tools != "" {
				argv[0] = filepath.Join(tools, argv[0])
			}
			runCtx, stop := context.WithTimeout(ctx, runLimit)
			cmd := exec.CommandContext(runCtx, "/usr/bin/sandbox-exec", append([]string{"-p", profile}, argv...)...)
			cmd.Dir = work
			cmd.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C", "HOME=" + scratch, "TMPDIR=" + scratch}
			cmd.WaitDelay = 5 * time.Second
			out, err := cmd.CombinedOutput()
			timedOut := runCtx.Err() != nil
			stop()
			r := runResult{ch, 0, "passed", tail(string(out))}
			var exit *exec.ExitError
			switch {
			case timedOut:
				r.Status, r.Outcome, r.Output = -1, "blocked", "timed out after "+runLimit.String()
			case errors.As(err, &exit):
				r.Status, r.Outcome = exit.ExitCode(), "failed"
			case err != nil:
				r.Status, r.Outcome, r.Output = -1, "blocked", err.Error()
			}
			if r.Outcome != "passed" && outcome == "passed" {
				outcome = r.Outcome
			}
			results = append(results, r)
		}
	}
	data, _ := json.Marshal(map[string]any{"outcome": outcome, "commit": commit, "at": at.Format(time.RFC3339Nano), "runner": runner, "results": results})
	os.MkdirAll(filepath.Join(cookRecords(code), run), 0700)
	chefWriteFile(filepath.Join(cookRecords(code), run, "result.json"), data)
	return run, outcome, results, runner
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
		reply := chefReply(c.op, rec.ID, "accepted", map[string]any{"receipt": map[string]string{"gate": "gates/" + id}})
		return reply, func() { gatesRun(context.WithoutCancel(ctx), c, rec.ID, id, h) }, nil
	})
}

func gatesRun(ctx context.Context, c chefCall, op, id string, h map[string]any) {
	candidate, base := h["candidate"].(string), fmt.Sprint(h["base"])
	revision := c.binding.Managed.CheckRevision
	record := map[string]any{"gate": id, "operation": op, "candidate": candidate, "base": base, "check_revision": revision, "kitchen": c.kitchen(),
		"card": h["card"], "slice": h["slice"], "allocation": h["allocation"], "runner_digest": "", "at": nowText()}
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
		checks, tools, policy, err := gatePolicy(ctx, c.code, revision, dir)
		if err != nil {
			return "blocked", err.Error()
		}
		record["policy_digest"] = policy
		run, outcome, _, runner := protectedRun(ctx, c, "gates", candidate, tools, checks)
		record["run"], record["runner_digest"] = run, runner
		return outcome, ""
	}()
	record["outcome"], record["reason"] = outcome, why
	record["receipt"] = sumOf(c.kitchen(), candidate, base, revision, fmt.Sprint(record["policy_digest"]), fmt.Sprint(record["runner_digest"]), outcome, id)
	crashPoint("gates-ran")
	recordCommit(c.code, op, 1, filepath.Join(cookRecords(c.code), "gates", id+".json"), record,
		event{Kind: "gates", Subject: candidate, Outcome: outcome, Record: "gates/" + id, Final: true})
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
			diff, _ = os.ReadFile(filepath.Join(filepath.Dir(f), "candidate.patch"))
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

// request_review {operation, candidate, card}: a reviewing cook through the one launch, in a read-only station at the
// candidate, under a reviewer identity its launcher makes. Its brief holds the sealed diff, the gate receipt and the
// writer's brief.
func chefRequestReview(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Operation string `json:"operation"`
		Candidate string `json:"candidate"`
		Card      string `json:"card"`
	}
	if err := chefFields(input, &req, "operation", "candidate", "card"); err != nil {
		return nil, err
	}
	if req.Operation != c.op || !initCommitID.MatchString(req.Candidate) || !chefCard.MatchString(req.Card) {
		return nil, chefRefusal{"bad-request", "request_review names its operation as the envelope does, a full candidate commit and its card", "Send the candidate a gates passed event gives."}
	}
	return chefSlotWrite(ctx, c, "request_review", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		l, err := reviewAdmit(ctx, c, rec.ID, req.Candidate, req.Card)
		if err != nil {
			return nil, nil, err
		}
		reply := chefReply(c.op, rec.ID, "accepted", map[string]any{"receipt": map[string]string{"allocation": l.Allocation, "station": l.Station}})
		return reply, func() { reviewPrepare(ctx, c.host, c.code, l) }, nil
	})
}

func reviewAdmit(ctx context.Context, c chefCall, op, candidate, card string) (launchRecord, error) {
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
	patch, _ := os.ReadFile(filepath.Join(cookRecords(c.code), "review", fmt.Sprint(h["allocation"]), "candidate.patch"))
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
	l := launchRecord{Allocation: allocation, Operation: op, Kitchen: c.kitchen(), Card: card, Holder: "reviewer-" + strings.ToLower(card),
		Station: stationPath(c.code, "review-"+allocation), Base: candidate, Brief: brief, Actor: c.actor, Model: model, Role: "review",
		Review: &launchReview{Candidate: candidate, Base: fmt.Sprint(h["base"]), Receipt: fmt.Sprint(gate["receipt"]), CheckRevision: fmt.Sprint(gate["check_revision"]),
			Slice: fmt.Sprint(h["slice"]), Lineage: lineage}}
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
		for _, m := range recordsOf(c.code, "main-checks") {
			if m["state"] == "pending" {
				return nil, nil, chefRefusal{"main-check-pending", "The check on main for " + fmt.Sprint(m["commit"]) + " is still pending", "Wait for its main-check event."}
			}
			if m["state"] == "hold" {
				return nil, nil, chefRefusal{"hold", "Main is on hold after its check failed at " + fmt.Sprint(m["commit"]), "Land the hold's fix first."}
			}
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
		// The checkout must be able to follow before main moves: the dry run fails when a touched path has unsaved or
		// untracked changes, and changes nothing.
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
// record naming any touched path left edited, the pending check on main, and the card's move. After the answer, the
// check on main runs.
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
	}
	if err := recordCommit(c.code, op, 1, file, landing, event{Kind: "landing", Subject: candidate, Outcome: "landed", Record: "landings/" + id, Final: true}); err != nil {
		return nil, nil, err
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
	return reply, func() { mainCheck(context.WithoutCancel(ctx), c, op, id, candidate) }, nil
}

// A landing that stopped before its receipt (R-JSTK-26, R-CAPI-6). Only its reflog entry proves its compare-and-swap
// ran. Without one, nothing is written: main still at the candidate's base means nothing changed, and main anywhere
// else, even at the candidate by the chef's own Git, is main-moved. With one, each touched path whose file still holds
// main's old content, or already the candidate's, follows the candidate; an edited one is left as it is and named.
// No other landing on main runs meanwhile, because each waits on the cook slots lock this holds.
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

// The check on main: the gate policy at the landed commit, its state green or hold.
func mainCheck(ctx context.Context, c chefCall, op, landing, commit string) {
	state, run, why := "hold", "", ""
	if dir, err := os.MkdirTemp("/private/tmp", "jstack-policy-"); err != nil {
		why = err.Error()
	} else {
		defer os.RemoveAll(dir)
		if checks, tools, _, err := gatePolicy(ctx, c.code, c.binding.Managed.CheckRevision, dir); err != nil {
			why = err.Error()
		} else if r, outcome, _, _ := protectedRun(ctx, c, "main-check", commit, tools, checks); outcome == "passed" {
			state, run = "green", r
		} else {
			run, why = r, "the gate policy "+outcome+" on main"
		}
	}
	check := map[string]any{"landing": landing, "commit": commit, "state": state, "run": run, "reason": why, "at": nowText()}
	recordCommit(c.code, op, 4, mainCheckFile(c.code, landing), check,
		event{Kind: "main-check", Subject: commit, Outcome: state, Record: "main-checks/" + landing, Final: true})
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
	return chefSlotWrite(ctx, c, "verify_card", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		ctx := context.WithoutCancel(ctx)
		card, err := cardNow(ctx, c, req.Card)
		if err != nil {
			return nil, nil, err
		}
		if card.Lane != "review" || !allLanded(c.code, card) {
			return nil, nil, chefRefusal{"not-in-review", req.Card + " is in " + card.Lane + " or has a slice not landed", "Verify a card once its landing moves it to Review."}
		}
		commit := cardCommit(c.code, req.Card)
		list, err := checkListAt(ctx, c.code, c.binding.Managed.CheckRevision)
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
		revision := c.binding.Managed.CheckRevision
		verification := map[string]any{"verification": id, "card": req.Card, "commit": commit, "check_revision": revision, "passed": true, "results": []runResult{}, "at": nowText()}
		if len(checks) == 0 && len(unrun) == 0 {
			return chefDone(c.op, rec.ID, verification), nil, nil
		}
		outcome, results := "passed", []runResult{}
		if len(checks) > 0 {
			var run string
			run, outcome, results, _ = protectedRun(ctx, c, "verify", commit, "", checks)
			verification["run"] = run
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
	})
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
