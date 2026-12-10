package main

// Chiperus's other level 2 routes (specifications/jstack/api-contract.md, "Level 2. Stations and cooks"): park_cook,
// resume_cook, line_check, card_edit and get_record.

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The launch most recently made for a slice, named by its station or by its slice ID, and the slice's station key.
func launchOfSlice(code initCheckout, slice string) (*launchRecord, string) {
	all, _ := launchAll(code)
	for i := len(all) - 1; i >= 0; i-- {
		if key := sliceKey(all[i].Card, all[i].Slice); key == slice || all[i].Slice == slice {
			return &all[i], key
		}
	}
	return nil, ""
}

// park_cook {operation, slice}: asks the slice's running cook to park at its next safe point. The park signal goes out
// in the answer to its next lease check, with a deadline of park_minutes. The final park event comes from the
// station's reconcile once the group is proved gone.
func chefParkCook(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Operation string `json:"operation"`
		Slice     string `json:"slice"`
	}
	if err := chefFields(input, &req, "operation", "slice"); err != nil {
		return nil, err
	}
	if req.Operation != c.op {
		return nil, chefRefusal{"bad-request", "park_cook names its operation as the envelope does", "Sign it with the same operation."}
	}
	return chefSlotWrite(ctx, c, "park_cook", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		l, key := launchOfSlice(c.code, req.Slice)
		if l == nil || !l.live() {
			return nil, nil, chefRefusal{"not-running", "Slice " + req.Slice + " has no running cook", "Read line_check for its station's state."}
		}
		if l.Park != nil {
			return nil, nil, chefRefusal{"parking", "Slice " + key + " is already parking", "Wait for its park event."}
		}
		report, err := chefReadReport(ctx, c)
		if err != nil {
			return nil, nil, err
		}
		if report.ParkMinutes == nil {
			return nil, nil, chefRefusal{"no-park-minutes", "kitchen.config sets no [team] park_minutes", "Add park_minutes under [team]."}
		}
		l.Park = &launchPark{rec.ID, time.Now().Add(time.Duration(*report.ParkMinutes) * time.Minute).UTC().Format(time.RFC3339)}
		if err := recordCommit(c.code, rec.ID, 1, launchFile(c.code, l.Allocation), l); err != nil {
			return nil, nil, err
		}
		return chefReply(c.op, rec.ID, "accepted", map[string]any{"receipt": map[string]string{"slice": key, "allocation": l.Allocation, "deadline": l.Park.Deadline}}), nil, nil
	})
}

// resume_cook {operation, slice, holder, reason}: a fresh cook on a parked or resumable station, once its last cook's
// group is proved gone. It keeps the slice's reservation and base, and its brief is written afresh with the card's
// owned paths now.
func chefResumeCook(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Operation string `json:"operation"`
		Slice     string `json:"slice"`
		Holder    string `json:"holder"`
		Reason    string `json:"reason"`
	}
	if err := chefFields(input, &req, "operation", "slice", "holder", "reason"); err != nil {
		return nil, err
	}
	if req.Operation != c.op || !cookHolder.MatchString(req.Holder) {
		return nil, chefRefusal{"bad-request", "resume_cook names its operation as the envelope does, and a holder name", "Send it again."}
	}
	switch req.Reason {
	case "resume", "replace":
	case "merge-main":
		return nil, chefRefusal{"level", "merge-main arrives with jstack level 3, with landing", "Resume with reason resume."}
	default:
		return nil, chefRefusal{"bad-request", "reason is resume, replace or merge-main", "Name why the cook resumes."}
	}
	return chefSlotWrite(ctx, c, "resume_cook", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		last, key := launchOfSlice(c.code, req.Slice)
		replaceRefused := func(why string) error {
			recordEvents(c.code, rec.ID, 1, event{Kind: "replace", Subject: cmpOr(key, req.Slice), Outcome: "refused", Record: "stations/" + key, Final: true})
			return chefRefusal{"not-stopped", why, "Wait for jstack to prove the old cook's process group gone, or tell the chef the cook is stuck."}
		}
		if last == nil {
			return nil, nil, chefRefusal{"no-station", "Slice " + req.Slice + " has no station", "Open a cook with open_cook."}
		}
		if last.live() || !groupGone(last.Identity) {
			return nil, nil, replaceRefused("Slice " + key + "'s cook is not proved stopped")
		}
		st, _, err := stationRead(c.code, key)
		if err != nil {
			return nil, nil, err
		}
		if st.State != "parked" && st.State != "released" {
			return nil, nil, chefRefusal{"not-resumable", "Slice " + key + "'s station is " + st.State + ": only a parked or released station is resumed", "Tell the chef about it."}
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
		l, err := launchAdmit(ctx, c, rec.ID, openRequest{req.Operation, last.Card, version, last.Slice, "", launchWords(last.Brief), last.Check.ID, req.Holder}, last.Allocation)
		if err != nil {
			return nil, nil, err
		}
		reply := chefReply(c.op, rec.ID, "accepted", map[string]any{"receipt": map[string]string{"allocation": l.Allocation, "station": l.Station, "holder": l.Holder}})
		return reply, func() { launchPrepare(ctx, c.host, c.code, c.binding, l) }, nil
	})
}

// Chiperus's words of a brief, without the lines jstack wrote.
func launchWords(brief string) string {
	words, _, _ := strings.Cut(brief, "\n\nOwns: ")
	return words
}

// line_check {}: each station's heartbeat and its age as the host recorded them, its commits ahead of its base and
// uncommitted files, and its state from the broker's last reconcile. For its live cook, from the allocation's journal:
// the age of its last output, whether a command is running, and the context and spend its last usage record shows,
// each a fraction of its limit; and whether a park is asked.
func chefLineCheck(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	if err := chefFields(input, nil); err != nil {
		return nil, err
	}
	unlock, err := cookSlotsLock(c.code)
	if err != nil {
		return nil, err
	}
	defer unlock()
	if err := cookSettle(ctx, c.host, c.code); err != nil {
		return nil, err
	}
	stations, err := stationAll(c.code)
	if err != nil {
		return nil, err
	}
	age := func(at string) any {
		t, err := time.Parse(time.RFC3339Nano, at)
		if err != nil {
			return nil
		}
		return int(time.Since(t).Seconds())
	}
	out := []map[string]any{}
	for _, st := range stations {
		ahead, uncommitted := 0, 0
		var lastCommit any
		if n, err := stationRun(ctx, st.Path, "rev-list", "--count", st.Base+"..HEAD"); err == nil {
			ahead, _ = strconv.Atoi(n)
		}
		if s, err := stationRun(ctx, st.Path, "status", "--porcelain", "--untracked-files=all"); err == nil && s != "" {
			uncommitted = strings.Count(s, "\n") + 1
		}
		if t, err := stationRun(ctx, st.Path, "log", "-1", "--format=%ct"); err == nil {
			if sec, err := strconv.ParseInt(t, 10, 64); err == nil {
				lastCommit = int(time.Since(time.Unix(sec, 0)).Seconds())
			}
		}
		var output, used, spent, baseline any
		running, parking := false, false
		if l, found, _ := launchRead(c.code, st.Allocation); found {
			if l.Baseline != nil {
				baseline = l.Baseline.Outcome
			}
			if l.live() {
				parking = l.Park != nil
				if session := stationSession(c.host, st.Allocation); session != "" {
					journal := filepath.Join(c.host.Home, ".chipolata-sessions", session+".jsonl")
					if info, err := os.Stat(journal); err == nil {
						output = int(time.Since(info.ModTime()).Seconds())
					}
					used, spent, running = journalView(journal, l.SpendLimit)
				}
			}
		}
		out = append(out, map[string]any{"slice": st.Slice, "card": st.Card, "holder": st.Holder, "allocation": st.Allocation, "state": st.State, "candidate": st.Candidate,
			"commits_ahead": ahead, "uncommitted": uncommitted, "last_commit_age": lastCommit, "heartbeat_age": age(st.Heartbeat),
			"output_age": output, "running": running, "parking": parking, "context": used, "todos": []string{}, "spend": spent, "reason": st.Reason, "baseline": baseline})
	}
	return chefDone("", "", map[string]any{"stations": out}), nil
}

// What a cook's journal shows: the context and spend of its last usage record, each a fraction of its limit or nil
// when unknown, and whether a command is running, its last record a command or write begun and not yet ended.
func journalView(journal string, spendLimit *float64) (any, any, bool) {
	data, err := os.ReadFile(journal)
	if err != nil {
		return nil, nil, false
	}
	type record struct {
		Type          string   `json:"type"`
		ContextTokens float64  `json:"contextTokens"`
		ContextWindow float64  `json:"contextWindow"`
		Price         *float64 `json:"apiPriceMicrousd"`
	}
	var last *record
	running := false
	for _, line := range strings.Split(string(data), "\n") {
		var r record
		if json.Unmarshal([]byte(line), &r) != nil {
			continue
		}
		running = r.Type == "command-start" || r.Type == "mutation-start"
		if r.Type == "usage" {
			last = &r
		}
	}
	if last == nil {
		return nil, nil, running
	}
	var used, spent any
	if last.ContextWindow > 0 {
		used = last.ContextTokens / last.ContextWindow
	}
	if spendLimit != nil && last.Price != nil {
		spent = *last.Price / 1e6 / *spendLimit
	}
	return used, spent, running
}

// card_edit {operation, card, version, action, value}: one Plans writer call on one card, as the executive chef, at
// the version Chiperus read. A scope edit is admitted under the cook slots lock: only while every allocation of the
// card is stopped, each path inside the grant and reserved by no other slice; it refreshes the admission and the
// slice's reservation with the new paths.
func chefCardEdit(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Operation string          `json:"operation"`
		Card      string          `json:"card"`
		Version   string          `json:"version"`
		Action    string          `json:"action"`
		Value     json.RawMessage `json:"value"`
	}
	if err := chefFields(input, &req, "operation", "card", "version", "action", "value"); err != nil {
		return nil, err
	}
	if req.Operation != c.op || !chefCard.MatchString(req.Card) {
		return nil, chefRefusal{"bad-request", "card_edit names its operation as the envelope does, and a card", "Send it again."}
	}
	return chefSlotWrite(ctx, c, "card_edit", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		dest, err := chefPlans(ctx, c)
		if err != nil {
			return nil, nil, err
		}
		tip, err := chefTip(ctx, dest)
		if err != nil {
			return nil, nil, err
		}
		cards, err := boardCards(ctx, c.host, dest.Plans, c.binding.Binding.Namespace, tip)
		if err != nil {
			return nil, nil, err
		}
		i := slices.IndexFunc(cards, func(x boardCard) bool { return x.ID == req.Card })
		if i < 0 {
			return nil, nil, chefRefusal{"no-card", req.Card + " is not a card in this kitchen's plans", "Read the board again."}
		}
		card := cards[i]
		var paths []string
		var action map[string]any
		bad := chefRefusal{"bad-request", "The value does not fit the action " + req.Action, "See card edits in Chiperus's contract."}
		switch req.Action {
		case "reword":
			var words string
			if json.Unmarshal(req.Value, &words) != nil {
				return nil, nil, bad
			}
			// A card's words never change under a live allocation, as its owned paths do not.
			if err := cardIdle(c.code, card.ID); err != nil {
				return nil, nil, err
			}
			action = map[string]any{"do": "edit", "field": "body", "was": card.Words, "to": words}
		case "priority":
			var p string
			if json.Unmarshal(req.Value, &p) != nil {
				return nil, nil, bad
			}
			action = map[string]any{"do": "priority", "priority": p}
			if p == "none" {
				action["priority"] = nil
			}
		case "size":
			var size struct {
				Range      string `json:"range"`
				Confidence string `json:"confidence"`
				Why        string `json:"why"`
			}
			if strictDecode(req.Value, &size) != nil {
				return nil, nil, bad
			}
			action = map[string]any{"do": "estimate", "range": size.Range, "confidence": size.Confidence, "why": size.Why}
		case "archive":
			var a string
			if json.Unmarshal(req.Value, &a) != nil || (a != "archive" && a != "back") {
				return nil, nil, bad
			}
			action = map[string]any{"do": "archive", "archived": a == "archive"}
		case "scope":
			if json.Unmarshal(req.Value, &paths) != nil || len(paths) == 0 {
				return nil, nil, bad
			}
			if err := scopeAdmit(c, card, paths); err != nil {
				return nil, nil, err
			}
			action = map[string]any{"do": "scope", "paths": paths}
		case "move", "split", "merge", "undo":
			return nil, nil, chefRefusal{"level", req.Action + " arrives with a later jstack level", "Use reword, priority, size, scope or archive."}
		default:
			return nil, nil, bad
		}
		b, err := bindingRead(c.code)
		if err != nil || b == nil {
			return nil, nil, fmt.Errorf("the binding is unreadable: %v", err)
		}
		commit, err := plansBrokerWrite(ctx, c.host, c.code, b, rec.ID, 1, "chef", "Chiperus", req.Card, req.Version, []any{action}, c.now)
		if err != nil {
			return nil, nil, err
		}
		// Killed here, a repeat finds the commit by its operation and finishes the scope and archive records.
		crashPoint("card-edit-committed")
		if paths != nil {
			if err := scopeRecord(ctx, c, card, paths, rec.ID); err != nil {
				return nil, nil, chefUnknown{err}
			}
		}
		if req.Action == "archive" && action["archived"] == true {
			archiveRelease(ctx, c.code, card.ID, rec.ID)
		}
		return chefDone(c.op, rec.ID, map[string]string{"commit": commit}), nil, nil
	})
}

// A card whose words, slices, checks or owned paths change has every allocation stopped first.
func cardIdle(code initCheckout, card string) error {
	all, err := launchAll(code)
	if err != nil {
		return err
	}
	for _, l := range all {
		if l.Card == card && l.live() {
			return chefRefusal{"allocation-live", card + " has a live allocation, " + l.Allocation, "Park the slice and wait for its park result."}
		}
	}
	return nil
}

// A scope edit's admission: every allocation of the card stopped, and each path inside the grant and held by no
// other slice.
func scopeAdmit(c chefCall, card boardCard, paths []string) error {
	if err := cardIdle(c.code, card.ID); err != nil {
		return err
	}
	for _, p := range paths {
		if !repoPath(p) || c.binding.Managed == nil || !grantHolds(c.binding.Managed.Paths, p) {
			return chefRefusal{"outside-grant", p + " is outside the checkout grant", "Ask the chef."}
		}
	}
	res, err := reservationsRead(c.code)
	if err != nil {
		return err
	}
	for _, s := range card.Slices {
		if other, held := res.holder(sliceKey(card.ID, s.ID), paths); other != "" && held.Card != card.ID {
			return chefRefusal{"reserved", "Card " + held.Card + " slice " + other + " holds a path the scope adds", "Try again once that slice lands or is abandoned."}
		}
	}
	return nil
}

// After a scope edit: the card's reserved slices and its admission take the new paths.
func scopeRecord(ctx context.Context, c chefCall, card boardCard, paths []string, op string) error {
	owned := slices.Clone(card.OwnedPaths)
	for _, p := range paths {
		if !slices.Contains(owned, p) {
			owned = append(owned, p)
		}
	}
	slices.Sort(owned)
	res, err := reservationsRead(c.code)
	if err != nil {
		return err
	}
	for key, r := range res.Slices {
		if r.Card == card.ID {
			r.Paths = owned
			res.Slices[key] = r
		}
	}
	if err := recordCommit(c.code, op, 0, reservationsFile(c.code), res); err != nil {
		return err
	}
	var a admission
	if found, err := recordRead(admissionFile(c.code, card.ID), &a); err != nil || !found {
		return err
	}
	a.OwnedPaths = owned
	dest, err := chefPlans(ctx, c)
	if err == nil {
		if tip, err := chefTip(ctx, dest); err == nil {
			_, a.Version, _ = plansCardAt(ctx, dest.Plans, c.binding.Binding.Namespace, tip, card.ID)
		}
	}
	return recordCommit(c.code, op, 0, admissionFile(c.code, card.ID), a)
}

// get_record {record}: one of this kitchen's records by its ID, its path under the kitchen's records, such as
// launches/<allocation>, stations/<slice>, scope/<request> or review/<allocation>/handin.json. It never reads the plans.
func chefGetRecord(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Record string `json:"record"`
	}
	if err := chefFields(input, &req, "record"); err != nil {
		return nil, err
	}
	top, _, _ := strings.Cut(req.Record, "/")
	if !repoPath(req.Record) || !slices.Contains([]string{"launches", "stations", "scope", "review", "runs", "admissions", "finalise"}, top) {
		return nil, chefRefusal{"unknown-record", req.Record + " is not a record of this kitchen", "Name a record an event gives."}
	}
	file := filepath.Join(cookRecords(c.code), req.Record)
	if filepath.Ext(file) == "" {
		file += ".json"
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, chefRefusal{"unknown-record", req.Record + " is not a record of this kitchen", "Name a record an event gives."}
	}
	var record any
	if json.Unmarshal(data, &record) != nil {
		record = string(data)
	}
	return chefDone("", "", record), nil
}

// Once a card is archived, each of its stations that holds nothing but its base, with no live cook, is removed and
// its slice gives its paths back, as one record write under the cook slots lock the caller holds. A station with work
// keeps its reservation, since that work can come back.
func archiveRelease(ctx context.Context, code initCheckout, card, op string) {
	stations, _ := stationAll(code)
	launches, _ := launchAll(code)
	res, err := reservationsRead(code)
	if err != nil {
		return
	}
	for _, st := range stations {
		if st.Card != card || slices.ContainsFunc(launches, func(l launchRecord) bool { return l.live() && sliceKey(l.Card, l.Slice) == st.Slice }) {
			continue
		}
		head, _ := stationRun(ctx, st.Path, "rev-parse", "HEAD")
		status, err := stationRun(ctx, st.Path, "status", "--porcelain", "--untracked-files=all")
		if err != nil || head != st.Base || status != "" {
			continue
		}
		os.RemoveAll(st.Path)
		chefWriteFile(stationFile(code, st.Slice), nil)
		delete(res.Slices, st.Slice)
	}
	for key, r := range res.Slices {
		if r.Card == card && !slices.ContainsFunc(stations, func(s stationRecord) bool { return s.Slice == key }) {
			delete(res.Slices, key)
		}
	}
	recordCommit(code, op, 0, reservationsFile(code), res)
}
