package main

// A reviewing cook's launcher (specifications/jstack/api-contract.md, "Decision channel"). The launcher makes the
// allocation's reviewer identity, gives its seed only to the cook on standard input, and keeps the public half in the
// launch record. The cook's first line on descriptor 3 is ready; each later line is a decision signed with that
// identity, which jstack checks and records as the candidate's review.

import (
	"bufio"
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"syscall"
)

// The domain tag a reviewer identity signs each decision under.
const reviewDecisionTag = "jstack-review-decision-v3\x00"

func (r *launcher) review(host initHost, l launchRecord, latch *os.File) int {
	say := func(format string, a ...any) { fmt.Fprintf(os.Stderr, "jstack launcher: "+format+"\n", a...) }
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err == nil {
		l, err = r.update(func(l *launchRecord) error {
			l.Review.PublicKey = hex.EncodeToString(public)
			return recordCommit(r.code, l.Operation, 0, launchFile(r.code, l.Allocation), l)
		})
	}
	if err != nil {
		say("the reviewer identity could not be made: %v", err)
		return r.finish(latch)
	}
	request, _ := json.Marshal(map[string]any{"Version": 2, "Role": "review", "Station": l.Station, "Slice": "", "Holder": l.Holder, "Card": l.Card,
		"AllocationID": l.Allocation, "Brief": l.Brief, "Check": "", "Model": l.Model, "Base": l.Review.Candidate, "Git": r.git,
		"Candidate": l.Review.Candidate, "ReviewBase": l.Review.Base, "Receipt": l.Review.Receipt, "CheckRevision": l.Review.CheckRevision,
		"ReviewerKey": hex.EncodeToString(private.Seed())})
	in, inW, err := os.Pipe() // 3: the cook's requests
	if err != nil {
		say("%v", err)
		return r.finish(latch)
	}
	outR, out, err := os.Pipe() // 4: jstack's answers
	if err != nil {
		say("%v", err)
		return r.finish(latch)
	}
	cook := exec.Command(filepath.Join(r.base, "bin/chipolata"), "--managed-cook")
	cook.Dir = l.Station
	cook.Env = initChipolataEnv(host, filepath.Join(r.base, "libexec"))
	cook.Stdin, cook.Stdout, cook.Stderr = bytes.NewReader(request), os.Stdout, os.Stderr
	cook.ExtraFiles = []*os.File{inW, outR}
	cook.SysProcAttr = &syscall.SysProcAttr{Setpgid: true, Pgid: r.pgid}
	err = cook.Start()
	inW.Close()
	outR.Close()
	if err != nil {
		say("Chipolata could not start: %v", err)
		in.Close()
		out.Close()
		return r.finish(latch)
	}
	if _, err := r.update(func(l *launchRecord) error {
		l.Chipolata = cook.Process.Pid
		return launchMove(r.code, l, "started", 4)
	}); err != nil {
		say("%v", err)
	}
	ready, done := make(chan struct{}), make(chan struct{})
	go func() { defer close(done); r.reviewChannel(in, out, ready, public) }()
	go r.watch(latch, ready)
	cook.Wait()
	<-done
	return r.finish(latch)
}

// One signed decision, its fields in the order the reviewer signs them.
type reviewDecision struct {
	Request       string `json:"request"`
	Allocation    string `json:"allocation"`
	Candidate     string `json:"candidate"`
	Base          string `json:"base"`
	CheckRevision string `json:"check_revision"`
	Receipt       string `json:"receipt"`
	Verdict       string `json:"verdict"`
	Findings      string `json:"findings"`
}

func (r *launcher) reviewChannel(in, out *os.File, ready chan struct{}, public ed25519.PublicKey) {
	defer in.Close()
	defer out.Close()
	scan := bufio.NewScanner(in)
	scan.Buffer(make([]byte, 4096), 256<<10)
	send := func(v map[string]any) {
		data, _ := json.Marshal(v)
		out.Write(append(data, '\n'))
	}
	refused := func(request, verb, code, why string) {
		send(map[string]any{"request": request, "verb": verb, "status": "refused", "code": code, "reason": why})
	}
	confirmed := false
	for scan.Scan() {
		var req struct {
			Request    string `json:"request"`
			Verb       string `json:"verb"`
			Allocation string `json:"allocation"`
			Decision   string `json:"decision"`
			Signature  string `json:"signature"`
		}
		if err := json.Unmarshal(scan.Bytes(), &req); err != nil || !chefOperation.MatchString(req.Request) {
			refused(req.Request, req.Verb, "bad-request", "a request is one JSON object with a request ID")
			continue
		}
		switch {
		case req.Verb == "ready":
			if confirmed || req.Allocation != r.id {
				send(map[string]any{"request": req.Request, "verb": "stop", "reason": "ready names another allocation, or came twice"})
				return
			}
			close(ready)
			l, err := r.update(func(l *launchRecord) error {
				if err := r.granted(*l); err != nil {
					return err
				}
				return launchMove(r.code, l, "confirmed", 6, event{Kind: "launch", Subject: l.Allocation, Outcome: "confirmed", Record: "launches/" + l.Allocation, Final: true})
			})
			if err != nil {
				send(map[string]any{"request": req.Request, "verb": "stop", "reason": err.Error()})
				return
			}
			launchOutcome(r.code, l, "confirmed")
			confirmed = true
			send(map[string]any{"request": req.Request, "verb": "go"})
		case !confirmed:
			refused(req.Request, req.Verb, "not-ready", "send ready first")
		case req.Verb == "decision":
			send(r.decide(req.Request, req.Decision, req.Signature, public))
		default:
			refused(req.Request, req.Verb, "bad-request", "a reviewing cook sends ready, then decisions")
		}
	}
}

// Checks one signed decision against the allocation's identity and what it reviews, and records it as the review.
// Its verdict event follows when the reviewer stops (launchStopped).
func (r *launcher) decide(request, decision, signature string, public ed25519.PublicKey) map[string]any {
	refused := func(code, why string) map[string]any {
		return map[string]any{"request": request, "verb": "decision", "status": "refused", "code": code, "reason": why}
	}
	sig, err := hex.DecodeString(signature)
	if err != nil || !ed25519.Verify(public, append([]byte(reviewDecisionTag), decision...), sig) {
		return refused("bad-signature", "the decision is not signed with this allocation's reviewer identity")
	}
	var d reviewDecision
	if err := json.Unmarshal([]byte(decision), &d); err != nil || d.Request != request {
		return refused("bad-request", "the decision is not one JSON object for this request")
	}
	if !slices.Contains([]string{"passed", "issues", "inconclusive", "withdrawn"}, d.Verdict) {
		return refused("bad-request", "a verdict is passed, issues, inconclusive or withdrawn")
	}
	var answer map[string]any
	_, err = r.update(func(l *launchRecord) error {
		rv := l.Review
		// R-JSTK-44: no allocation that contributed to the candidate counts as its reviewer.
		if slices.Contains(rv.Lineage, d.Allocation) || slices.Contains(rv.Lineage, l.Allocation) {
			answer = refused("in-lineage", "the decision is by an allocation in the candidate's contributor lineage")
			return nil
		}
		if d.Allocation != l.Allocation || d.Candidate != rv.Candidate || d.Base != rv.Base || d.CheckRevision != rv.CheckRevision || d.Receipt != rv.Receipt {
			answer = refused("not-this-review", "the decision names another allocation, candidate, base, check revision or gate receipt")
			return nil
		}
		if !l.live() || rv.Retired != "" {
			answer = refused("retired", "the allocation has stopped; its reviewer identity is retired")
			return nil
		}
		if err := r.granted(*l); err != nil {
			return err
		}
		record := map[string]any{"review": l.Allocation, "verdict": d.Verdict, "findings": d.Findings, "candidate": rv.Candidate, "base": rv.Base,
			"receipt": rv.Receipt, "check_revision": rv.CheckRevision, "allocation": l.Allocation, "public_key": rv.PublicKey, "card": l.Card,
			"slice": rv.Slice, "decision": decision, "signature": signature, "at": nowText()}
		if d.Verdict == "issues" {
			// The failure record: the review itself, charged to the card and slice.
			record["budget"] = "slice:" + rv.Slice
		}
		if err := recordCommit(r.code, l.Operation, 8, filepath.Join(cookRecords(r.code), "reviews", l.Allocation+".json"), record); err != nil {
			return err
		}
		answer = map[string]any{"request": request, "verb": "decision", "status": "done", "review": "reviews/" + l.Allocation, "verdict": d.Verdict}
		return nil
	})
	if err != nil {
		return refused("refused", err.Error())
	}
	return answer
}
