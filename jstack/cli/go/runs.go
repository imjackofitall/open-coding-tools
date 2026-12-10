package main

// Runs of a long job (specifications/jstack/architecture.md, "The event log"; R-JSTK-31, R-JSTK-33, R-JSTK-34 and
// R-JSTK-36). Each run has its own folder, runs/<job>/<UTC time>_<run ID>/, made exclusively: run.json, each step's
// stdout, stderr and result, and result.json. A run ends passed, failed, timed-out, stopped or interrupted, and a
// retry is a new run that names the one it follows. While a run goes, the host running it leads its own process group
// and holds the run's lock in running/. jstack reports nothing running from a record alone: the first host call that
// can take a run's lock finds its host gone, ends what is left of its groups, and records it interrupted, with the
// job's own final record and event, once.

import (
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// What a run's end writes: the job's own record, under the records, with its final event, for the operation that
// asked for it. A job with no record of its own ends with a run event.
type runJob struct {
	Job    string         `json:"job"`
	Op     string         `json:"operation"`
	Step   int            `json:"step"`
	Record string         `json:"record"`
	Fields map[string]any `json:"fields"`
	Event  event          `json:"event"`
}

// A running run, as running/<run ID>.json holds it: its job, its folder and the process groups to end if its host
// is lost.
type runIndex struct {
	runJob
	Run   string `json:"run"`
	Group int    `json:"group"`
	Check int    `json:"check_group"`
}

type runHandle struct {
	code initCheckout
	idx  runIndex
	lock *os.File
}

func runningDir(code initCheckout) string { return filepath.Join(cookRecords(code), "running") }

func runID(run string) string { return run[len(run)-36:] }

// Starts a run of job on commit: its folder, its lock held by this process, this process leading its own group, and
// its index. follows names the attempt this one retries, if any.
func runStart(code initCheckout, job runJob, commit, follows string) (*runHandle, error) {
	at, id := time.Now().UTC(), newAllocation()
	run := filepath.Join("runs", job.Job, at.Format("20060102T150405Z")+"_"+id)
	folder := filepath.Join(cookRecords(code), run)
	if err := os.MkdirAll(filepath.Dir(folder), 0700); err != nil {
		return nil, err
	}
	// Exclusive: no run writes another's folder.
	if err := os.Mkdir(folder, 0700); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(runningDir(code), 0700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(runningDir(code), id+".lock"), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		lock.Close()
		return nil, err
	}
	group := 0
	if syscall.Setpgid(0, 0) == nil || syscall.Getpgrp() == os.Getpid() {
		group = os.Getpid()
	}
	h := &runHandle{code, runIndex{job, run, group, 0}, lock}
	head, _ := json.Marshal(map[string]any{"run": run, "job": job.Job, "commit": commit, "group": group, "follows": follows, "started": at.Format(time.RFC3339Nano)})
	if err := chefWriteFile(filepath.Join(folder, "run.json"), head); err != nil {
		h.release()
		return nil, err
	}
	return h, h.save()
}

func (h *runHandle) save() error {
	return durableWrite(runningDir(h.code), runID(h.idx.Run)+".json", h.idx, false)
}

func (h *runHandle) release() {
	id := runID(h.idx.Run)
	os.Remove(filepath.Join(runningDir(h.code), id+".json"))
	os.Remove(filepath.Join(runningDir(h.code), id+".lock"))
	h.lock.Close()
}

// The digest of each file in the run's folder, by name.
func runFiles(code initCheckout, run string) map[string]string {
	files := map[string]string{}
	entries, _ := os.ReadDir(filepath.Join(cookRecords(code), run))
	for _, e := range entries {
		if data, err := os.ReadFile(filepath.Join(cookRecords(code), run, e.Name())); err == nil && e.Type().IsRegular() {
			files[e.Name()] = contentDigest(data)
		}
	}
	return files
}

// A job record's receipt: the digest of everything else it says, its run and the digest of each file it relies on.
func sealRecord(m map[string]any) {
	delete(m, "receipt")
	data, _ := json.Marshal(m)
	m["receipt"] = sumOf(string(data))
}

// Ends the run with its job's record and final event, written once: a record already there is the run's end, and
// stands. The operation's outcome then names it, and the run leaves running/. A job that writes its own record ends
// with a run event only when its run was lost.
func (h *runHandle) end(record map[string]any, outcome string) {
	ev := h.idx.Event
	file := filepath.Join(cookRecords(h.code), h.idx.Record+".json")
	var was map[string]any
	switch {
	case h.idx.Record == "":
		if outcome == "interrupted" {
			recordEvents(h.code, h.idx.Op, h.idx.Step, event{Kind: "run", Subject: h.idx.Run, Outcome: outcome, Record: h.idx.Run, Final: true})
		}
		h.release()
		return
	case func() bool { found, _ := recordRead(file, &was); return found }():
		outcome = firstText(was["outcome"], outcome)
	default:
		ev.Outcome = outcome
		recordCommit(h.code, h.idx.Op, h.idx.Step, file, record, ev)
	}
	if rec, err := opRead(opKitchenDir(h.code), h.idx.Op); err == nil && rec != nil && rec.Receipt != nil && rec.Outcome == nil {
		rec.Outcome, _ = json.Marshal(map[string]string{"outcome": outcome, "record": h.idx.Record, "run": h.idx.Run})
		opReplace(opKitchenDir(h.code), *rec)
	}
	h.release()
}

func firstText(vs ...any) string {
	for _, v := range vs {
		if s, ok := v.(string); ok && s != "" {
			return s
		}
	}
	return ""
}

// Every run running/ lists whose host is gone, recorded interrupted: its groups ended, its folder's result written
// if its host wrote none, and its job's record and final event. A run whose lock is held is running.
func runsSettle(code initCheckout) {
	files, _ := filepath.Glob(filepath.Join(runningDir(code), "*.json"))
	for _, f := range files {
		id := filepath.Base(f[:len(f)-len(".json")])
		lock, err := os.OpenFile(filepath.Join(runningDir(code), id+".lock"), os.O_RDWR|syscall.O_NOFOLLOW, 0)
		if err != nil {
			continue
		}
		if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
			lock.Close()
			continue
		}
		h := &runHandle{code: code, lock: lock}
		if found, err := recordRead(f, &h.idx); !found || err != nil || h.idx.Run == "" {
			// Its host ended it meanwhile.
			lock.Close()
			continue
		}
		for _, g := range []int{h.idx.Group, h.idx.Check} {
			if g > 1 && g != syscall.Getpgrp() {
				syscall.Kill(-g, syscall.SIGKILL)
			}
		}
		result := filepath.Join(cookRecords(code), h.idx.Run, "result.json")
		if _, err := os.Stat(result); errors.Is(err, os.ErrNotExist) {
			data, _ := json.Marshal(map[string]any{"outcome": "interrupted", "at": nowText(), "reason": "its host's process group was gone"})
			chefWriteFile(result, data)
		}
		record := maps.Clone(h.idx.Fields)
		if record == nil {
			record = map[string]any{}
		}
		record["outcome"], record["run"], record["files"], record["reason"] = "interrupted", h.idx.Run, runFiles(code, h.idx.Run), "its run's host was lost"
		sealRecord(record)
		h.end(record, "interrupted")
	}
}
