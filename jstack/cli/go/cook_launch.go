package main

// open_cook's host call (specifications/jstack/architecture.md, "Allocations", steps 1 and 2): admission under the
// cook slots lock, the launch record with its reservation and slot, then the station repository, the lease and the
// cook's check, and the pane host's request to start jstack's launcher. Every host call that takes the cook slots lock
// first settles the launches no live launcher carries, by their state, as "Allocations" sets out.

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

var cookHolder = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// How long a launch may sit admitted, prepared or unconfirmed before jstack undoes or stops it. Only the fixture
// binary changes it, so a test on real processes need not wait two minutes.
var launchPatience = 2 * time.Minute

func newAllocation() string {
	var b [16]byte
	rand.Read(b[:])
	b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
	h := hex.EncodeToString(b[:])
	return h[:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}

// The allocation a resume takes its slice from: the one the board names for the slice, else the launch it resumes.
func launchWas(card boardCard, slice, resumeOf string) string {
	if resumeOf == "" {
		return ""
	}
	for _, s := range card.Slices {
		if s.ID == slice && s.Allocation != nil {
			return *s.Allocation
		}
	}
	return resumeOf
}

// A station's name: the slice's ID for a card's one implicit slice, else the card and the slice.
func sliceKey(card, slice string) string {
	if slice == card {
		return card
	}
	return card + "." + slice
}

func stationPath(code initCheckout, key string) string {
	return filepath.Join(code.Root, ".stations", key)
}

func nowText() string { return time.Now().UTC().Format(time.RFC3339Nano) }

// Runs one of Chiperus's writes that the cook slots lock admits. A repeat of its operation ID answers the first
// receipt, open while a live process carries it, or refused as a conflict or a fence. A new request is recorded,
// exclusively, before any effect; admit then decides it, and after, when it is not nil, runs once its receipt is
// durable. It runs still under the lock, but for a gate run, which runs for its own limits while other writes go on.
// A landing's after only starts the check on main in its own host, so a land refused as main-check-pending
// (R-JSTK-41) never waits on it.
func chefSlotWrite(ctx context.Context, c chefCall, route string, input []byte, admit func(rec *opRecord) (json.RawMessage, func(), error), preflight ...func() error) (json.RawMessage, error) {
	key, dir := c.key(c.op), opKitchenDir(c.code)
	digest := opDigest(input)
	locked, err := cookSlotsLock(c.code)
	if err != nil {
		return nil, err
	}
	unlock := sync.OnceFunc(locked)
	defer unlock()
	finish := func(after func()) {
		if route == "run_gates" {
			unlock()
		}
		if after != nil {
			after()
		}
	}
	if err := cookSettle(ctx, c.host, c.code); err != nil {
		return nil, err
	}
	rec, err := opRead(dir, key)
	if err != nil {
		return nil, err
	}
	switch opReplay(rec, digest, c.now) {
	case opAnswered:
		return rec.Receipt, nil
	case opOpen:
		return chefReply(c.op, key, "open", map[string]any{}), nil
	case opFenced:
		return chefRefused(c.op, key, chefRefusal{"fenced", "A lookup fenced operation " + c.op + " before it arrived", "Decide afresh under a new operation ID."}), nil
	case opConflict:
		return chefRefused(c.op, key, chefRefusal{"conflict", "Operation " + c.op + " already ran with other input", "Use a new operation ID for a different request."}), nil
	case opRecover:
		// Stopped before its receipt: what its effects show it did answers it, and with no effect nothing happened.
		var reply json.RawMessage
		var after func()
		if route == "land" {
			reply, after, err = landRecovered(ctx, c, key, rec)
		} else {
			reply, err = slotRecovered(ctx, c, route, key, rec)
		}
		if err != nil {
			return nil, err
		}
		if reply == nil {
			reply = chefRefused(c.op, key, chefRefusal{"interrupted", "The request stopped before it was admitted, and changed nothing", "Send it again under a new operation ID."})
			rec.Outcome = reply
		}
		rec.Receipt, rec.Claim = reply, nil
		if err := opReplace(dir, *rec); err != nil {
			return nil, err
		}
		finish(after)
		return reply, nil
	}
	if err := chefGranted(ctx, c, c.actor); err != nil {
		return nil, err
	}
	for _, check := range preflight {
		if err := check(); err != nil {
			if r, ok := chefAsRefusal(err); ok {
				return chefRefused(c.op, key, r), nil
			}
			return nil, err
		}
	}
	authority, _ := json.Marshal(c.actor)
	rec = &opRecord{ID: key, Caller: "chiperus", Destination: c.kitchen(), Route: route, Request: input, Digest: digest, Authority: authority, Claim: opClaimNow(c.now)}
	created, err := opCreate(dir, *rec)
	if err != nil {
		return nil, chefUnknown{err}
	}
	if !created {
		return nil, chefUnknown{errors.New("operation " + key + " was created by another request meanwhile; repeat it")}
	}
	crashPoint("slot-recorded")
	reply, after, err := admit(rec)
	if r, ok := chefAsRefusal(err); ok {
		reply, err = chefRefused(c.op, key, r), nil
		rec.Outcome = reply
	}
	if err != nil {
		return nil, chefUnknown{err}
	}
	var shape struct{ Status string }
	if json.Unmarshal(reply, &shape) == nil && shape.Status == "done" {
		rec.Outcome = reply
	}
	rec.Receipt, rec.Claim = reply, nil
	crashPoint("slot-admitted")
	if err := opReplace(dir, *rec); err != nil {
		return nil, chefUnknown{err}
	}
	crashPoint("slot-receipt")
	finish(after)
	return reply, nil
}

// The launch an operation admitted, if any.
func launchOfOperation(code initCheckout, key string) *launchRecord {
	all, _ := launchAll(code)
	for i := range all {
		if all[i].Operation == key {
			return &all[i]
		}
	}
	return nil
}

// What a Chiperus write stopped before its receipt did, read from its effects: the launch it admitted (open_cook and
// resume_cook), the park it asked for (park_cook), or its plans commit (card_edit), whose scope or archive records it
// then finishes. Nil when it did nothing.
func slotRecovered(ctx context.Context, c chefCall, route, key string, rec *opRecord) (json.RawMessage, error) {
	switch route {
	case "open_cook", "resume_cook", "request_review", "request_repair":
		if l := launchOfOperation(c.code, key); l != nil {
			receipt := map[string]string{"allocation": l.Allocation, "station": l.Station, "holder": l.Holder}
			switch route {
			case "request_review":
				delete(receipt, "holder")
			case "request_repair":
				receipt["budget"] = l.Repair
			}
			return chefReply(c.op, key, "accepted", map[string]any{"receipt": receipt}), nil
		}
	case "run_gates":
		// The run started before the receipt; once settled its record says how it ended.
		for _, g := range recordsOf(c.code, "gates") {
			if g["operation"] == key {
				rec.Outcome, _ = json.Marshal(map[string]any{"outcome": g["outcome"], "record": "gates/" + fmt.Sprint(g["gate"]), "run": g["run"]})
				return chefReply(c.op, key, "accepted", map[string]any{"receipt": map[string]string{"gate": "gates/" + fmt.Sprint(g["gate"])}}), nil
			}
		}
	case "verify_card":
		var v map[string]any
		if found, err := recordRead(filepath.Join(cookRecords(c.code), "verifications", sumOf(key)[:24]+".json"), &v); found && err == nil {
			reply := chefDone(c.op, key, v)
			rec.Outcome = reply
			return reply, nil
		}
	case "park_cook":
		all, err := launchAll(c.code)
		if err != nil {
			return nil, err
		}
		for _, l := range all {
			if l.Park != nil && l.Park.Operation == key {
				return chefReply(c.op, key, "accepted", map[string]any{"receipt": map[string]string{"slice": sliceKey(l.Card, l.Slice), "allocation": l.Allocation, "deadline": l.Park.Deadline}}), nil
			}
		}
	case "card_edit":
		dest, err := chefPlans(ctx, c)
		if err != nil {
			return nil, err
		}
		commit, err := plansFindCommit(ctx, dest.Plans, dest.Ref, key, 1)
		if err != nil || commit == "" {
			return nil, err
		}
		var req struct {
			Card   string          `json:"card"`
			Action string          `json:"action"`
			Value  json.RawMessage `json:"value"`
		}
		json.Unmarshal(rec.Request, &req)
		var value any
		json.Unmarshal(req.Value, &value)
		switch {
		case req.Action == "scope":
			var paths []string
			json.Unmarshal(req.Value, &paths)
			tip, err := chefTip(ctx, dest)
			if err != nil {
				return nil, err
			}
			cards, err := boardCards(ctx, c.host, dest.Plans, c.binding.Binding.Namespace, tip)
			if err != nil {
				return nil, err
			}
			if i := slices.IndexFunc(cards, func(x boardCard) bool { return x.ID == req.Card }); i >= 0 {
				if err := scopeRecord(ctx, c, cards[i], paths, key); err != nil {
					return nil, err
				}
			}
		case req.Action == "archive" && value == "archive":
			archiveRelease(ctx, c.code, req.Card, key)
		}
		reply := chefDone(c.op, key, map[string]string{"commit": commit})
		rec.Outcome = reply
		return reply, nil
	case "publish_cards", "admit_card":
		dest, err := chefPlans(ctx, c)
		if err != nil {
			return nil, err
		}
		commit, err := plansFindCommit(ctx, dest.Plans, dest.Ref, key, 1)
		if err != nil || commit == "" {
			return nil, err
		}
		reply := chefDone(c.op, key, map[string]string{"commit": commit})
		if route == "publish_cards" {
			var req struct {
				Menu  string    `json:"menu"`
				Cards []stcCard `json:"cards"`
			}
			json.Unmarshal(rec.Request, &req)
			if reply, err = stcPublished(ctx, c, dest, commit, req.Menu, req.Cards, key); err != nil {
				return nil, err
			}
		}
		rec.Outcome = reply
		return reply, nil
	}
	return nil, nil
}

// Writes the final outcome of the operation that began a launch.
func launchOutcome(code initCheckout, l launchRecord, outcome string) {
	dir := opKitchenDir(code)
	rec, err := opRead(dir, l.Operation)
	if err != nil || rec == nil || rec.Outcome != nil {
		return
	}
	rec.Outcome, _ = json.Marshal(map[string]string{"launch": outcome, "allocation": l.Allocation, "reason": l.Reason})
	opReplace(dir, *rec)
}

type openRequest struct {
	Operation string `json:"operation"`
	Card      string `json:"card"`
	Version   string `json:"version"`
	Slice     string `json:"slice"`
	Title     string `json:"title"`
	Brief     string `json:"brief"`
	Check     string `json:"check"`
	Holder    string `json:"holder"`
}

// open_cook: one writing cook through the one launch.
func chefOpenCook(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req openRequest
	if err := chefFields(input, &req, "operation", "card", "version", "slice", "title", "brief", "check", "holder"); err != nil {
		return nil, err
	}
	if req.Operation != c.op || !chefCard.MatchString(req.Card) || !initStationName.MatchString(req.Slice) || !cookHolder.MatchString(req.Holder) || strings.TrimSpace(req.Brief) == "" {
		return nil, chefRefusal{"bad-request", "open_cook names its operation as the envelope does, a card, a slice, a holder name and a brief", "Send the card and slice as read_board gives them."}
	}
	return chefSlotWrite(ctx, c, "open_cook", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		l, err := launchAdmit(ctx, c, rec.ID, req, "", "", "")
		if err != nil {
			return nil, nil, err
		}
		reply := chefReply(c.op, rec.ID, "accepted", map[string]any{"receipt": map[string]string{"allocation": l.Allocation, "station": l.Station, "holder": l.Holder}})
		return reply, func() { launchPrepare(ctx, c.host, c.code, c.binding, l) }, nil
	})
}

// Step 1, under the cook slots lock: the signer, grant and binding (checked by the caller), the switch, the limit, the
// card's admission at the version named, the check, and the slice's reservation. It writes the launch record, with
// launch started, then the reservation. resumeOf names the allocation a resume carries on from, merge the main
// commit a resume with merge-main merges, its new base, and repair a correction's budget key.
func launchAdmit(ctx context.Context, c chefCall, op string, req openRequest, resumeOf, merge, repair string) (launchRecord, error) {
	report, err := chefReadReport(ctx, c)
	if err != nil {
		return launchRecord{}, err
	}
	if len(report.Problems) > 0 {
		return launchRecord{}, report.Problems[0]
	}
	if s, _, err := switchRead(c.code); err != nil {
		return launchRecord{}, err
	} else if s.State != "on" {
		return launchRecord{}, chefRefusal{"kitchen-off", "The kitchen is off, so no cook is admitted", "Ask the chef to switch the kitchen on."}
	}
	all, err := launchAll(c.code)
	if err != nil {
		return launchRecord{}, err
	}
	live := 0
	for _, l := range all {
		if l.live() {
			live++
		}
	}
	if live >= *report.CookLimit {
		return launchRecord{}, chefRefusal{"cook-limit", fmt.Sprintf("The kitchen runs %d cooks, its limit", live), "Wait for a cook to stop."}
	}
	dest, err := chefPlans(ctx, c)
	if err != nil {
		return launchRecord{}, err
	}
	tip, err := chefTip(ctx, dest)
	if err != nil {
		return launchRecord{}, err
	}
	cards, err := boardCards(ctx, c.host, dest.Plans, c.binding.Binding.Namespace, tip)
	if err != nil {
		return launchRecord{}, err
	}
	i := slices.IndexFunc(cards, func(x boardCard) bool { return x.ID == req.Card })
	if i < 0 {
		return launchRecord{}, chefRefusal{"no-card", req.Card + " is not a card in this kitchen's plans", "Read the board again."}
	}
	card := cards[i]
	if card.Version != req.Version {
		return launchRecord{}, chefRefusal{"conflict", fmt.Sprintf("%s changed: you read version %s and it is now %s", card.ID, req.Version, card.Version), "Read the board again."}
	}
	basis := admissionBasisRead(ctx, c, cards)
	if err := admitInPlace(c, cards, basis); err != nil {
		return launchRecord{}, err
	}
	if resumeOf != "" && (card.Lane == "doing" || repair != "" && card.Lane == "review") {
		// A resume carries on its own admission, and a correction on a card whose slices have landed carries it too.
		basis.admitted[card.ID] = admission{ExecutiveChef: basis.chef}
		card.Lane = "doing"
	}
	if why := basis.reasons(card, req.Slice); len(why) > 0 {
		return launchRecord{}, chefRefusal{"not-admissible", req.Card + " cannot be admitted: " + strings.Join(why, "; "), "Fix what each reason names, then read the board again."}
	}
	if !slices.ContainsFunc(card.Checks, func(ch boardCheck) bool { return ch.ID == req.Check && (ch.Slice == req.Slice || ch.Slice == "") }) {
		return launchRecord{}, chefRefusal{"bad-check", req.Check + " is not a check on " + req.Card + " for slice " + req.Slice, "Name a check the card holds for that slice."}
	}
	entry, ok := basis.checks.Valid[req.Check]
	if !ok || len(entry.Run) == 0 {
		return launchRecord{}, chefRefusal{"bad-check", "Check list entry " + req.Check + " is not a command check: " + basis.checks.Invalid[req.Check], "Name an entry with run."}
	}
	key := sliceKey(req.Card, req.Slice)
	res, err := reservationsRead(c.code)
	if err != nil {
		return launchRecord{}, err
	}
	held := reservations{Slices: maps.Clone(res.Slices)}
	if strings.HasPrefix(repair, "hold:") && mainNow(c.code, "")["state"] == "hold" {
		// While main is on hold, its fix is admitted over a reservation held only by another slice's sealed, unlanded
		// candidate. That candidate is refused main-moved once the fix lands, and merges main (R-CHEF-8).
		for name := range held.Slices {
			st, found, _ := stationRead(c.code, name)
			if found && st.State == "sealed" && !slices.ContainsFunc(all, func(l launchRecord) bool { return l.live() && sliceKey(l.Card, l.Slice) == name }) {
				delete(held.Slices, name)
			}
		}
	}
	// A slice of an archived card whose cook is proved stopped gives its paths back, once nothing else refuses.
	var retire []string
	for {
		other, r := held.holder(key, card.OwnedPaths)
		if other == "" {
			break
		}
		if err := archivedHolder(ctx, c.code, cards, all, other, r, req.Card); err != nil {
			return launchRecord{}, err
		}
		retire = append(retire, other)
		delete(held.Slices, other)
	}
	for _, l := range all {
		if l.live() && sliceKey(l.Card, l.Slice) == key {
			return launchRecord{}, chefRefusal{"busy", "Slice " + key + " already has a cook launching or running", "Park it first."}
		}
	}
	if st, found, _ := stationRead(c.code, key); found && resumeOf == "" && st.State != "" {
		return launchRecord{}, chefRefusal{"station-exists", "Slice " + key + " already has a station, " + st.State, "Resume it with resume_cook."}
	}
	brief, err := launchBrief(req.Brief, card.OwnedPaths, entry.Inputs)
	if err != nil {
		return launchRecord{}, err
	}
	base, err := initLandingRefRead(ctx, c.code, "rev-parse", "--verify", "-q", c.binding.Binding.IntegrationRef+"^{commit}")
	if err != nil {
		return launchRecord{}, err
	}
	model := ""
	if report.CookModel != nil {
		model = *report.CookModel
	}
	l := launchRecord{Allocation: newAllocation(), Operation: op, Kitchen: c.kitchen(), Card: req.Card, Version: req.Version, Slice: req.Slice, Title: card.Title,
		Holder: req.Holder, Station: stationPath(c.code, key), Base: strings.TrimSpace(base), Brief: brief, Paths: card.OwnedPaths, Actor: c.actor,
		Model: model, ResumeOf: resumeOf, Was: launchWas(card, req.Slice, resumeOf), Check: launchCheck{ID: entry.ID, Run: entry.Run, Proves: entry.Proves, Report: entry.Report,
			Inputs: entry.Inputs, Source: checkSource(entry), Revision: c.binding.Managed.CheckRevision}, SpendLimit: report.CookSpend}
	if len(l.Check.Inputs) == 0 {
		l.Check.Inputs = []string{"."}
	}
	if resumeOf != "" {
		st, _, _ := stationRead(c.code, key)
		l.Base = st.Base
	}
	l.Merge, l.Repair = merge, repair
	// The archived slices' stations go, then their reservations, and only then is this launch admitted.
	for _, other := range retire {
		if err := stationRetire(ctx, c.code, other); err != nil {
			return launchRecord{}, err
		}
		delete(res.Slices, other)
		if err := recordCommit(c.code, op, 0, reservationsFile(c.code), res); err != nil {
			return launchRecord{}, err
		}
	}
	// The launch record first: a kill after it leaves a launch that the patience undoes, releasing its reservation,
	// never a reservation that no launch holds.
	if err := launchMove(c.code, &l, "admitted", 1, event{Kind: "launch", Subject: l.Allocation, Outcome: "started", Record: "launches/" + l.Allocation}); err != nil {
		return launchRecord{}, err
	}
	crashPoint("launch-recorded")
	res.Slices[key] = reservation{req.Card, card.OwnedPaths, l.Allocation}
	if err := recordCommit(c.code, op, 0, reservationsFile(c.code), res); err != nil {
		return launchRecord{}, err
	}
	if card.Lane == "ready" {
		a := admission{card.ID, card.Version, sliceIDs(card), card.OwnedPaths, checkIDs(card), basis.approval, basis.chef}
		if err := recordCommit(c.code, op, 0, admissionFile(c.code, card.ID), a); err != nil {
			return launchRecord{}, err
		}
	}
	return l, nil
}

// Refuses a launch over slice other's reservation r unless other gives its paths back (architecture.md, "Path
// reservations"): its card archived, every cook it had proved stopped, and no uncommitted file in its station, which
// removing the station would lose.
func archivedHolder(ctx context.Context, code initCheckout, cards []boardCard, all []launchRecord, other string, r reservation, owner string) error {
	i := slices.IndexFunc(cards, func(x boardCard) bool { return x.ID == r.Card })
	running := slices.ContainsFunc(all, func(l launchRecord) bool { return sliceKey(l.Card, l.Slice) == other && (l.live() || !groupGone(l.Identity)) })
	if i < 0 || cards[i].Archived == nil || running {
		return chefRefusal{"reserved", "Card " + r.Card + " slice " + other + " holds a path " + owner + " owns", "Wait for " + r.Card + " to land or be archived."}
	}
	st, found, err := stationRead(code, other)
	if err != nil || !found || !stationExists(st.Path) {
		return err
	}
	status, err := stationRun(ctx, st.Path, "status", "--porcelain", "--untracked-files=all")
	if err != nil {
		return err
	}
	if status != "" {
		return chefRefusal{"reserved", "Archived card " + r.Card + " slice " + other + " holds a path " + owner + " owns, and its station has uncommitted files: " + strings.ReplaceAll(status, "\n", "; "),
			"Ask the chef to keep them with station keep or remove them, then open the cook again."}
	}
	return nil
}

// Removes slice key's station once its card is archived, keeping its slice branch and every commit on it in the main
// checkout, then its record. The caller holds the cook slots lock. A repeat after a kill finishes what the first left.
func stationRetire(ctx context.Context, code initCheckout, key string) error {
	st, found, err := stationRead(code, key)
	if err != nil || !found {
		return err
	}
	branch := "refs/heads/slice/" + key
	if stationExists(st.Path) {
		head, err := stationRun(ctx, st.Path, "rev-parse", branch)
		if err != nil {
			return err
		}
		// A branch still at its base holds nothing main lacks.
		if head != st.Base {
			dir, err := os.MkdirTemp("", "jstack-retire-*")
			if err != nil {
				return err
			}
			defer os.RemoveAll(dir)
			bundle := filepath.Join(dir, "slice.bundle")
			if _, err := stationRun(ctx, st.Path, "bundle", "create", bundle, branch, "^"+st.Base); err != nil {
				return err
			}
			if _, err := initLandingRefRead(ctx, code, "fetch", "--no-tags", "-q", bundle, branch+":"+branch); err != nil {
				return fmt.Errorf("slice %s's branch could not be kept in the main checkout: %w", key, err)
			}
		}
	}
	if err := os.RemoveAll(st.Path); err != nil {
		return err
	}
	return chefWriteFile(stationFile(code, key), nil)
}

func sliceIDs(card boardCard) []string {
	var ids []string
	for _, s := range card.Slices {
		ids = append(ids, s.ID)
	}
	return ids
}

func checkIDs(card boardCard) []string {
	var ids []string
	for _, ch := range card.Checks {
		ids = append(ids, ch.ID)
	}
	return ids
}

// The brief jstack writes into the station: Chiperus's words, then the card's owned paths and the check's inputs. A
// brief that already declares other ones is refused.
func launchBrief(words string, owns, inputs []string) (string, error) {
	if len(inputs) == 0 {
		inputs = []string{"."}
	}
	lines := map[string]string{"Owns:": strings.Join(owns, ", "), "Check inputs:": strings.Join(inputs, ", ")}
	for _, line := range strings.Split(words, "\n") {
		t := strings.TrimSpace(line)
		for label, want := range lines {
			if v, ok := strings.CutPrefix(t, label); ok && strings.TrimSpace(v) != want {
				return "", chefRefusal{"bad-brief", "The brief declares " + label + " " + strings.TrimSpace(v) + ", not the card's " + want, "Leave the Owns and Check inputs lines to jstack."}
			}
		}
	}
	return strings.TrimRight(words, "\n") + "\n\nOwns: " + lines["Owns:"] + "\nCheck inputs: " + lines["Check inputs:"] + "\n", nil
}

// The cook's self-contained TypeScript check, built from its check list entry. It runs the entry's run and, with
// proves, passes only when the fresh JUnit report holds exactly one passing, unskipped test of that exact name. The
// report is read under $TMPDIR, the check's scratch folder, the one place its sandbox lets it write, in the cook, at
// the base and in a rerun alike. A command that cannot start exits 125, which the launcher records as blocked.
func checkSource(e checkEntry) string {
	run, _ := json.Marshal(e.Run)
	proves, _ := json.Marshal(e.Proves)
	report, _ := json.Marshal(e.Report)
	return `const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const run = ` + string(run) + `, proves = ` + string(proves) + `, report = ` + string(report) + `;
if (report && !process.env.TMPDIR) { console.error("jstack check: the report needs TMPDIR, the check's scratch folder"); process.exit(125); }
const at = report && require("node:path").join(process.env.TMPDIR, report);
if (at) fs.rmSync(at, { force: true });
const r = spawnSync(run[0], run.slice(1), { stdio: "inherit" });
if (r.error) { console.error("jstack check: could not run " + run[0] + ": " + r.error.message); process.exit(125); }
if (r.status !== 0) process.exit(r.status ?? 1);
if (proves) {
  let xml = "";
  try { xml = fs.readFileSync(at, "utf8"); } catch { console.error("jstack check: no report at $TMPDIR/" + report); process.exit(1); }
  const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const named = [...xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)].filter((m) => unescape((/\bname="([^"]*)"/.exec(m[1]) || [])[1] || "") === proves);
  if (named.length !== 1) { console.error("jstack check: the report holds " + named.length + " tests named " + proves); process.exit(1); }
  if (/<(failure|error|skipped)\b/.test(named[0][3] || "")) { console.error("jstack check: " + proves + " did not pass"); process.exit(1); }
}
process.exit(0);
`
}

// Step 2: the station repository and its lease, the trust boundary checks, then the pane host's request to start the
// launcher. A failure runs the compensations in reverse and ends the launch undone.
func launchPrepare(ctx context.Context, host initHost, code initCheckout, b *bindingFile, l launchRecord) {
	key := sliceKey(l.Card, l.Slice)
	fail := func(why string) { launchUndo(ctx, code, &l, why) }
	made, err := stationMake(ctx, code, l, b.Binding.IntegrationRef)
	l.Made = made
	if err == nil && l.Merge != "" {
		err = stationMerge(ctx, code, &l, b.Binding.IntegrationRef)
	}
	if err != nil {
		fail("the station could not be prepared: " + err.Error())
		return
	}
	st, _, _ := stationRead(code, key)
	st.Slice, st.Card, st.Path, st.Base, st.Branch = key, l.Card, l.Station, l.Base, "refs/heads/slice/"+key
	st.Holder, st.Allocation, st.Since, st.Heartbeat, st.State, st.Reason = l.Holder, l.Allocation, nowText(), "", "live", ""
	st.History = append(st.History, l.Holder)
	if err := recordCommit(code, l.Operation, 2, stationFile(code, key), st); err != nil {
		fail(err.Error())
		return
	}
	if err := stationBoundary(ctx, l.Station); err != nil {
		fail(err.Error())
		return
	}
	identity, err := stationIdentityAt(l.Station)
	if err != nil {
		fail("the station identity could not be recorded: " + err.Error())
		return
	}
	l.StationIdentity = &identity
	if err := stationGate(l.Station, l.Allocation, l.Paths); err != nil {
		fail("the station gate could not be written: " + err.Error())
		return
	}
	// The host killed here leaves an admitted launch with its station made, which the line check undoes.
	crashPoint("prepare-made")
	if err := launchMove(code, &l, "prepared", 2); err != nil {
		fail(err.Error())
		return
	}
	// The host killed here leaves a prepared launch whose pane never opened, which the line check undoes.
	crashPoint("prepare-prepared")
	if err := launchPane(ctx, host, code, l); err != nil {
		fail(err.Error())
	}
}

// The cook's pane, opened by the pane host with the launcher as its command, in the station. In Play Pen, whose MCP
// address Chiperus passes on as PLAY_PEN_MCP, Play Pen's open_pane opens it. Otherwise Nodeterm's shim does, acting for
// the Nodeterm pane Chiperus runs in, so it gets that pane's NODETERM_ session variables and nothing else of the caller's.
func launchPane(ctx context.Context, host initHost, code initCheckout, l launchRecord) error {
	command := shellQuote(host.Executable) + " __launch-cook " + shellQuote(code.Root) + " " + l.Allocation
	if mcp := os.Getenv("PLAY_PEN_MCP"); mcp != "" {
		return playPenOpen(ctx, mcp, l, command)
	}
	shim := filepath.Join(host.Home, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh")
	cmd := exec.CommandContext(ctx, "/bin/sh", shim, "open-terminal", "--cmd="+command, "--cwd="+l.Station, "--request-id="+l.Allocation, "--run-now")
	cmd.Env = append([]string{"HOME=" + host.Home, "PATH=/usr/bin:/bin", "LC_ALL=C"}, nodetermSession()...)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("the pane host could not open the cook's pane: %v %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// One open_pane call to Play Pen at mcp, answered within 10 seconds. show is false so the pane the chef is looking at
// stays shown. The kitchen sets no cook effort, so none is sent and Play Pen records none.
func playPenOpen(ctx context.Context, mcp string, l launchRecord, command string) error {
	args := map[string]any{"id": l.Allocation, "command": command, "cwd": l.Station, "model": l.Model, "show": false}
	if l.Title != "" {
		args["title"] = l.Title
	}
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": "open_pane", "arguments": args}})
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	fail := func(why string) error {
		return errors.New("the pane host could not open the cook's pane: Play Pen " + why)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, mcp, bytes.NewReader(body))
	if err != nil {
		return fail(err.Error())
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return fail(err.Error())
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fail("answered " + res.Status)
	}
	var reply struct {
		Error  *struct{ Message string } `json:"error"`
		Result *struct {
			IsError bool `json:"isError"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.NewDecoder(res.Body).Decode(&reply); err != nil {
		return fail("answered no JSON-RPC: " + err.Error())
	}
	if reply.Error != nil {
		return fail("refused: " + reply.Error.Message)
	}
	if reply.Result == nil || reply.Result.IsError {
		why := "refused"
		if reply.Result != nil && len(reply.Result.Content) > 0 {
			why += ": " + reply.Result.Content[0].Text
		}
		return fail(why)
	}
	return nil
}

// The NODETERM_ variables of the pane this process runs in: its node, its hook endpoint and its canvas grant.
func nodetermSession() []string {
	var env []string
	for _, kv := range os.Environ() {
		if strings.HasPrefix(kv, "NODETERM_") {
			env = append(env, kv)
		}
	}
	return env
}

// The station git, run in the station repository with a fixed environment.
func stationGit(ctx context.Context, dir string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "/usr/bin/git", append([]string{"-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-C", dir}, args...)...)
	cmd.Env = []string{"LC_ALL=C", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_TERMINAL_PROMPT=0", "HOME=/nonexistent"}
	return cmd
}

func stationRun(ctx context.Context, dir string, args ...string) (string, error) {
	out, err := stationGit(ctx, dir, args...).Output()
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		err = fmt.Errorf("git %s: %s", args[0], strings.TrimSpace(string(exit.Stderr)))
	}
	return strings.TrimSpace(string(out)), err
}

// Makes the slice's standalone station repository at its base, or reuses the one a resume carries on: no linked
// worktree, no remote, no alternates, its one ref the slice branch, and only the base commit with its tree and blobs,
// recorded as a shallow boundary. It answers whether this launch made it.
func stationMake(ctx context.Context, code initCheckout, l launchRecord, integration string) (bool, error) {
	key := sliceKey(l.Card, l.Slice)
	if _, err := os.Stat(filepath.Join(l.Station, ".git")); err == nil {
		head, err := stationRun(ctx, l.Station, "symbolic-ref", "HEAD")
		if err != nil || head != "refs/heads/slice/"+key {
			return false, errors.New("the existing station is not on its slice branch")
		}
		return false, nil
	}
	if err := stationExclude(code); err != nil {
		return false, err
	}
	if err := os.MkdirAll(l.Station, 0700); err != nil {
		return false, err
	}
	branch := "refs/heads/slice/" + key
	steps := [][]string{
		{"init", "-q", "--template=", "--initial-branch=slice/" + key},
		{"fetch", "-q", "--no-tags", "--no-recurse-submodules", "--update-head-ok", "--depth=1", "file://" + code.Common, integration + ":" + branch},
		{"reset", "-q", "--hard", branch},
	}
	for _, args := range steps {
		if _, err := stationRun(ctx, l.Station, args...); err != nil {
			return true, err
		}
	}
	os.Remove(filepath.Join(l.Station, ".git", "FETCH_HEAD"))
	head, err := stationRun(ctx, l.Station, "rev-parse", "HEAD")
	if err != nil || head != l.Base {
		return true, fmt.Errorf("the integration ref moved from %s while the station was made", l.Base)
	}
	return true, nil
}

// .stations/ is the kitchen's, never tracked.
func stationExclude(code initCheckout) error {
	file := filepath.Join(code.Common, "info", "exclude")
	data, _ := os.ReadFile(file)
	if slices.Contains(strings.Split(string(data), "\n"), "/.stations/") {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
		return err
	}
	f, err := os.OpenFile(file, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0644)
	if err != nil {
		return err
	}
	_, err = f.WriteString("/.stations/\n")
	return errors.Join(err, f.Close())
}

// The trust boundary a station repository must meet before a cook sees any object: standalone, with no remote,
// alternates or included configuration, and no tree holding a .plans/ path.
func stationBoundary(ctx context.Context, station string) error {
	if cfg, _ := stationRun(ctx, station, "config", "--local", "--name-only", "--get-regexp", `^(include|includeif)\.|^core\.hookspath$`); cfg != "" {
		return errors.New("the station's Git configuration includes other files or points its hooks elsewhere: " + cfg)
	}
	gitDir := filepath.Join(station, ".git")
	if info, err := os.Lstat(gitDir); err != nil || !info.IsDir() {
		return errors.New("the station is not a standalone repository")
	}
	if _, err := os.Stat(filepath.Join(gitDir, "objects", "info", "alternates")); err == nil {
		return errors.New("the station has alternates")
	}
	if remotes, _ := stationRun(ctx, station, "remote"); remotes != "" {
		return errors.New("the station has a remote")
	}
	if refs, _ := stationRun(ctx, station, "for-each-ref", "--format=%(refname)"); strings.Count(refs, "\n") > 0 || !strings.HasPrefix(refs, "refs/heads/slice/") {
		return errors.New("the station holds refs besides its slice branch: " + refs)
	}
	commits, err := stationRun(ctx, station, "rev-list", "--all")
	if err != nil {
		return err
	}
	return plansFree(commits, func(commit string) (string, error) {
		return stationRun(ctx, station, "ls-tree", "-r", "-t", "--name-only", commit)
	})
}

// R-PLANS-22: none of these commits holds a tree with a .plans/ path, each listed by lsTree.
func plansFree(commits string, lsTree func(commit string) (string, error)) error {
	for _, commit := range strings.Fields(commits) {
		names, err := lsTree(commit)
		if err != nil {
			return err
		}
		for _, name := range strings.Split(names, "\n") {
			if name == ".plans" || strings.HasPrefix(name, ".plans/") {
				return errors.New("commit " + commit + " holds a .plans/ tree, which no station may expose")
			}
		}
	}
	return nil
}

// A resume with merge-main: main's commit, fetched alone at depth one, merged into the clean slice branch with the
// station's old base as the merge base, before the cook starts. That commit is the launch's new base. Main moved
// again, or a conflict, undoes the launch.
func stationMerge(ctx context.Context, code initCheckout, l *launchRecord, integration string) error {
	key := sliceKey(l.Card, l.Slice)
	if status, err := stationRun(ctx, l.Station, "status", "--porcelain"); err != nil || status != "" {
		return fmt.Errorf("the station has changes not committed: %v %s", err, status)
	}
	if _, err := stationRun(ctx, l.Station, "fetch", "-q", "--no-tags", "--no-recurse-submodules", "--depth=1", "file://"+code.Common, integration); err != nil {
		return err
	}
	fetched, err := stationRun(ctx, l.Station, "rev-parse", "FETCH_HEAD")
	os.Remove(filepath.Join(l.Station, ".git", "FETCH_HEAD"))
	if err != nil || fetched != l.Merge {
		return fmt.Errorf("main moved from %s while the station merged it", l.Merge)
	}
	head, err := stationRun(ctx, l.Station, "rev-parse", "HEAD")
	if err != nil {
		return err
	}
	tree, err := stationRun(ctx, l.Station, "merge-tree", "--write-tree", "--merge-base="+l.Base, head, l.Merge)
	if err != nil {
		return fmt.Errorf("main does not merge cleanly into slice/%s: %v %s", key, err, tree)
	}
	merged, err := stationRun(ctx, l.Station, "-c", "user.name=jstack", "-c", "user.email=jstack@jstack.invalid", "commit-tree", strings.Fields(tree)[0], "-p", head, "-p", l.Merge, "-m", "Merge main into slice/"+key)
	if err != nil {
		return err
	}
	// Git checks for ignored path collisions before moving the branch to the prepared merge commit.
	if _, err := stationRun(ctx, l.Station, "merge", "-q", "--ff-only", "--no-overwrite-ignore", "--no-autostash", merged); err != nil {
		return fmt.Errorf("cannot safely update the station; preserve any conflicting local files and retry: %w", err)
	}
	l.Base = l.Merge
	return nil
}

// The trust boundary's sandbox check, made before any process of the launch starts. The installed cook prints the
// Seatbelt profile its check runs get, for a probe folder, and jstack runs /bin/ls under that profile against each
// place a cook must never read: the plans root, the main checkout's .git, the kitchen's records, the private review
// store, the owner account folder, every other station and the chef's home folder. Each must fail, and a file in the
// probe folder must still read, so a profile that denies everything cannot pass by accident.
func cookSandbox(ctx context.Context, host initHost, code initCheckout, l launchRecord, cook string) error {
	b, err := bindingRead(code)
	if err != nil || b == nil {
		return errors.New("the binding cannot be read")
	}
	probe, err := os.MkdirTemp("/private/tmp", "jstack-probe-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(probe)
	work, scratch := filepath.Join(probe, "work"), filepath.Join(probe, "scratch")
	for _, dir := range []string{work, scratch} {
		if err := os.Mkdir(dir, 0700); err != nil {
			return err
		}
	}
	if err := os.WriteFile(filepath.Join(work, "probe"), []byte("probe\n"), 0600); err != nil {
		return err
	}
	profile, err := cookProfile(ctx, host, cook, work, scratch)
	if err != nil {
		return err
	}
	reads := func(path string) bool {
		cmd := exec.CommandContext(ctx, "/usr/bin/sandbox-exec", "-p", profile, "/bin/ls", path)
		cmd.Env, cmd.Dir = []string{"PATH=/usr/bin:/bin", "LC_ALL=C"}, work
		return cmd.Run() == nil
	}
	if !reads(filepath.Join(work, "probe")) {
		return errors.New("the cook's sandbox profile does not let a check read its own folder")
	}
	denied := [][2]string{
		{"the plans root", b.Binding.PlansRoot},
		{"the main checkout's .git", code.Common},
		{"the kitchen's records", cookRecords(code)},
		{"the private review store", filepath.Join(cookRecords(code), "review")},
		{"the owner account folder", filepath.Dir(host.Grants)},
		{"the chef's home folder", host.Home},
	}
	others, _ := os.ReadDir(filepath.Join(code.Root, ".stations"))
	for _, o := range others {
		if at := filepath.Join(code.Root, ".stations", o.Name()); at != l.Station {
			denied = append(denied, [2]string{"another station", at})
		}
	}
	for _, d := range denied {
		if _, err := os.Stat(d[1]); err == nil && reads(d[1]) {
			return fmt.Errorf("the cook's sandbox profile lets a check read %s, %s", d[0], d[1])
		}
	}
	return nil
}

// The Seatbelt profile the installed cook gives a check run in root, writing only scratch.
func cookProfile(ctx context.Context, host initHost, cook, root, scratch string) (string, error) {
	cmd := exec.CommandContext(ctx, filepath.Join(cook, "bin/chipolata"), "--managed-profile", root, scratch)
	cmd.Env, cmd.Dir = []string{"HOME=" + host.Home, "PATH=/usr/bin:/bin", "LC_ALL=C"}, root
	profile, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("the cook did not give its sandbox profile: %v", err)
	}
	return string(profile), nil
}

// The station's Git gate: jstack's pre-commit hook in the station's own .git/hooks, written fresh for each allocation
// from its owned paths. It refuses a commit that stages a path outside them (a folder owns everything
// under it) or under .plans/. The cook's Git runs it on every commit, and Chipolata refuses a station without it. The
// cook cannot change it: its sandbox writes only its owned paths, and only its Git writes .git.
func stationGate(station, allocation string, owns []string) error {
	patterns := make([]string, 0, len(owns))
	for _, o := range owns {
		patterns = append(patterns, shellQuote(o)+"|"+shellQuote(o)+"/*")
	}
	allowed := "'')"
	if len(patterns) > 0 {
		allowed = strings.Join(patterns, "|") + ")"
	}
	script := "#!/bin/sh\n" +
		stationGateStamp(allocation) + "\n" +
		"set -o pipefail\n" +
		"git diff --cached --name-only --no-renames | while IFS= read -r p; do\n" +
		"  case $p in\n" +
		"    .plans|.plans/*) ;;\n" +
		"    " + allowed + " continue ;;\n" +
		"  esac\n" +
		"  echo \"jstack station gate: $p is outside the slice's owned paths\" >&2\n" +
		"  exit 1\n" +
		"done\n"
	hooks := filepath.Join(station, ".git", "hooks")
	if err := os.MkdirAll(hooks, 0755); err != nil {
		return err
	}
	tmp := filepath.Join(hooks, ".pre-commit."+allocation)
	if err := os.WriteFile(tmp, []byte(script), 0755); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(hooks, "pre-commit"))
}

func stationGateStamp(allocation string) string {
	return "# jstack's station gate for allocation " + allocation + ". jstack writes it; do not edit."
}

// Runs the compensations of a launch that failed before it was spawned, in reverse, each only while its precondition
// holds, and records each on the launch record as it is made, so a host killed between two still shows the first.
// Then it records the launch undone with a final launch failed.
func launchUndo(ctx context.Context, code initCheckout, l *launchRecord, why string) {
	key := sliceKey(l.Card, l.Slice)
	compensated := func(what string) {
		l.Compensations = append(l.Compensations, what)
		recordCommit(code, l.Operation, 0, launchFile(code, l.Allocation), l)
	}
	if st, found, _ := stationRead(code, key); found && st.Allocation == l.Allocation {
		// A fresh launch is admitted only where no station exists, so its station is its own to remove, even when the
		// host died before recording that it made it.
		made := l.Made || l.ResumeOf == ""
		clean := false
		if made {
			head, _ := stationRun(ctx, l.Station, "rev-parse", "HEAD")
			status, err := stationRun(ctx, l.Station, "status", "--porcelain")
			clean = err == nil && head == l.Base && status == ""
		}
		if clean || (made && !stationExists(l.Station)) {
			os.RemoveAll(l.Station)
			chefWriteFile(stationFile(code, key), nil)
			compensated("station removed")
		} else {
			st.Holder, st.Allocation, st.State = "", "", "released"
			recordCommit(code, l.Operation, 0, stationFile(code, key), st)
			compensated("station released")
		}
		crashPoint("undo-compensated")
	}
	if l.ResumeOf == "" {
		if res, err := reservationsRead(code); err == nil && res.Slices[key].Allocation == l.Allocation {
			delete(res.Slices, key)
			recordCommit(code, l.Operation, 0, reservationsFile(code), res)
			compensated("reservation returned")
		}
	}
	if l.Role == "review" {
		os.RemoveAll(l.Station)
	}
	l.Reason = why
	launchMove(code, l, "undone", 9, event{Kind: "launch", Subject: l.Allocation, Outcome: "failed", Record: "launches/" + l.Allocation, Final: true})
	launchOutcome(code, *l, "failed")
}

func stationExists(station string) bool {
	_, err := os.Stat(filepath.Join(station, ".git"))
	return err == nil
}

// The boot session, so a restart proves every process of an earlier boot gone.
func bootSession() string {
	s, _ := syscall.Sysctl("kern.bootsessionuuid")
	return s
}

// A process's start time, which tells a reused process ID apart. The locale and time zone are fixed, so a start read
// under one environment matches the same start read under another.
func procStart(pid int) string {
	cmd := exec.Command("/bin/ps", "-o", "lstart=", "-p", strconv.Itoa(pid))
	cmd.Env = []string{"LC_ALL=C", "TZ=UTC"}
	out, _ := cmd.Output()
	return strings.TrimSpace(string(out))
}

// Whether a launch's group is proved gone: another boot, no live process in it, or its ID now held by a process that
// started at another time than the watcher. A live group's ID is never given to a new process, so that reuse proves
// every member of the watcher's group gone. A watcher start never read proves nothing.
func groupGone(id *launchIdentity) bool {
	if id == nil || id.PGID <= 1 {
		return true
	}
	if id.Boot != bootSession() {
		return true
	}
	if errors.Is(syscall.Kill(-id.PGID, 0), syscall.ESRCH) {
		return true
	}
	start := procStart(id.PGID)
	return id.WatcherStart != "" && start != "" && start != id.WatcherStart
}

// Whether the launcher that carries a launch still runs.
func launcherAlive(id *launchIdentity) bool {
	return id != nil && id.Boot == bootSession() && syscall.Kill(id.LauncherPID, 0) == nil && procStart(id.LauncherPID) == id.LauncherStart
}

// Settles every launch no live launcher carries, by its state, as "Allocations" sets out. The caller holds the cook
// slots lock.
func cookSettle(ctx context.Context, host initHost, code initCheckout) error {
	all, err := launchAll(code)
	if err != nil {
		return err
	}
	for i := range all {
		l := &all[i]
		if !l.live() || launcherAlive(l.Identity) {
			continue
		}
		since, _ := time.Parse(time.RFC3339Nano, l.History[len(l.History)-1].At)
		old := time.Since(since) > launchPatience
		switch l.State {
		case "admitted", "prepared":
			if old {
				launchUndo(ctx, code, l, "no launcher started within the launch patience")
			}
			continue
		case "spawned", "started":
			if l.Identity == nil {
				launchUndo(ctx, code, l, "the launcher stopped before it recorded the process identity")
				continue
			}
			if committed := launchCardCommitted(ctx, code, *l); committed {
				launchMove(code, l, "confirmed", 6, event{Kind: "launch", Subject: l.Allocation, Outcome: "confirmed", Record: "launches/" + l.Allocation, Final: true})
				launchOutcome(code, *l, "confirmed")
			} else if !groupGone(l.Identity) {
				if old {
					syscall.Kill(-l.Identity.PGID, syscall.SIGKILL)
				}
				continue
			}
		}
		if groupGone(l.Identity) {
			if err := launchStopped(ctx, host, code, l); err != nil {
				return err
			}
		}
	}
	return nil
}

// Whether the plans branch holds the commit that took the card for this launch.
func launchCardCommitted(ctx context.Context, code initCheckout, l launchRecord) bool {
	b, err := bindingRead(code)
	if err != nil || b == nil {
		return false
	}
	plans, err := initIdentity(b.Binding.PlansRoot)
	if err != nil {
		return false
	}
	found, _ := plansFindCommit(ctx, plans, b.Binding.PlansBranch, l.Operation, 5)
	return found != ""
}

// Records a launch whose group is proved gone as stopped, with launch stopped once it was confirmed and launch failed
// otherwise, then reconciles its station and gives back the slot. Its card writes killed past their commit finish
// first, so their events come before the stop. The stop is jstack's own operation.
func launchStopped(ctx context.Context, host initHost, code initCheckout, l *launchRecord) error {
	if err := cardWritesFinish(ctx, code, *l); err != nil {
		return err
	}
	outcome := "failed"
	if slices.ContainsFunc(l.History, func(s launchStep) bool { return s.State == "confirmed" }) {
		outcome = "stopped"
	}
	stop := operationKey(l.Kitchen, "jstack", "stop-"+l.Allocation)
	l.State = "stopped"
	l.History = append(l.History, launchStep{"stopped", nowText()})
	events := []event{{Kind: "launch", Subject: l.Allocation, Outcome: outcome, Record: "launches/" + l.Allocation, Final: true}}
	if l.Review != nil {
		// The reviewer identity dies with its allocation: no decision signed with it counts after this. Its verdict is
		// announced only now, so nothing lands on a review whose reviewer still holds a station.
		l.Review.Retired = nowText()
		var v struct {
			Verdict string `json:"verdict"`
		}
		if data, err := os.ReadFile(filepath.Join(cookRecords(code), "reviews", l.Allocation+".json")); err == nil && json.Unmarshal(data, &v) == nil {
			events = append(events, event{Kind: "verdict", Subject: l.Review.Candidate, Outcome: v.Verdict, Record: "reviews/" + l.Allocation, Final: true})
		}
	}
	if err := recordCommit(code, stop, 1, launchFile(code, l.Allocation), l, events...); err != nil {
		return err
	}
	if outcome == "failed" {
		launchOutcome(code, *l, "failed")
	}
	if l.Role == "review" {
		os.RemoveAll(l.Station)
		return nil
	}
	// A park's final event belongs to the park_cook operation that asked for it.
	if l.Park != nil {
		stop = l.Park.Operation
	}
	stationReconcile(ctx, host, code, *l, stop)
	return nil
}
