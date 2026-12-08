package main

// Level 2's reads and the chef's switch (specifications/jstack/api-contract.md, "Level 2. Stations and cooks"): the
// kitchen switch, read_board with each card's admission, the card check list at the grant's check revision, and the
// admission rules open_cook checks.

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
)

// jstack kitchen on and off: the chef's switch record, written under the cook slots lock, which the caller holds, and
// then the event log lock, with its kitchen event.
func (c chefPlace) kitchenSwitch(b *bindingFile, state string) chefRoute {
	r := c.kitchenRoute("kitchen "+state, b.Binding.Kitchen)
	r.Stranded = nil
	r.Result = func(rec opRecord) any { return map[string]string{"state": state} }
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		var req struct {
			State string `json:"state"`
		}
		if err := strictDecode(e.Request, &req); err != nil || req.State != state {
			return chefPrepared{}, refuse("bad-request", "The switch is {state}, on or off, as the verb names it", "Run jstack kitchen on or jstack kitchen off.")
		}
		if !committed {
			if _, err := kitchenResolve(c.ctx, c.code, c.account); err != nil {
				return chefPrepared{}, err
			}
		}
		data, _ := json.Marshal(kitchenSwitch{state, time.Unix(e.Time, 0).UTC().Format(time.RFC3339), e.Operation, signed})
		return chefPrepared{Effects: []chefEffect{chefFileEffect(switchFile(c.code), data)},
			Events: []event{{Kind: "kitchen", Subject: b.Binding.Kitchen, Outcome: state, Record: "switch", Final: true}}}, nil
	}
	return r
}

// One entry of jstack-card-checks.json.
type checkEntry struct {
	ID     string   `json:"id"`
	Run    []string `json:"run,omitempty"`
	Proves string   `json:"proves,omitempty"`
	Rule   string   `json:"rule,omitempty"`
	Report string   `json:"report,omitempty"`
	Inputs []string `json:"inputs,omitempty"`
	Look   string   `json:"look,omitempty"`
}

// The kitchen's card check list at a revision: each valid entry by its ID, and each invalid one with why.
type checkList struct {
	Valid   map[string]checkEntry
	Invalid map[string]string
}

func checkListAt(ctx context.Context, code initCheckout, revision string) (checkList, error) {
	list := checkList{map[string]checkEntry{}, map[string]string{}}
	text, err := initLandingRefRead(ctx, code, "cat-file", "blob", revision+":jstack-card-checks.json")
	if err != nil {
		return list, refuse("no-check-list", "jstack-card-checks.json is not a file at the grant's check revision "+revision, "Commit the card check list, then ask the chef for a grant naming that commit.")
	}
	var file struct {
		Checks []json.RawMessage `json:"checks"`
	}
	if err := strictDecode([]byte(text), &file); err != nil {
		return list, refuse("bad-check-list", "jstack-card-checks.json at "+revision+" is not {checks: [...]}: "+err.Error(), "Fix the check list, then ask the chef for a new grant.")
	}
	for i, raw := range file.Checks {
		var e checkEntry
		why := ""
		switch err := strictDecode(raw, &e); {
		case err != nil:
			why = err.Error()
		case !chefOperation.MatchString(e.ID):
			why = "its id is not a short name"
		case list.Valid[e.ID].ID != "" || list.Invalid[e.ID] != "":
			why = "its id is used twice"
		case (len(e.Run) == 0) == (e.Look == ""):
			why = "it needs exactly one of run or look"
		case slices.Contains(e.Run, ""):
			why = "its run holds an empty argument"
		case e.Proves != "" && (e.Report == "" || !repoPath(e.Report)):
			why = "proves needs report, a path inside the worktree"
		case e.Report != "" && e.Proves == "":
			why = "report is only for proves"
		case slices.ContainsFunc(e.Inputs, func(p string) bool { return p != "." && !repoPath(p) }):
			why = "an input is not a path inside the worktree"
		}
		if why != "" {
			id := e.ID
			if id == "" {
				id = fmt.Sprintf("entry %d", i+1)
			}
			list.Invalid[id] = why
			continue
		}
		list.Valid[e.ID] = e
	}
	return list, nil
}

// A repository-relative path that stays inside the worktree.
func repoPath(p string) bool {
	return p != "" && !filepath.IsAbs(p) && filepath.Clean(p) == p && p != ".." && !strings.HasPrefix(p, "../") && !strings.HasPrefix(p, ".git")
}

// One card as plans-board reads it from the plans branch.
type boardSlice struct {
	ID         string  `json:"id"`
	Title      string  `json:"title"`
	Words      string  `json:"words"`
	State      string  `json:"state"`
	Allocation *string `json:"allocation"`
}

type boardCheck struct {
	ID    string `json:"id"`
	Slice string `json:"slice"`
	Item  string `json:"item"`
}

type boardCard struct {
	ID         string       `json:"id"`
	Version    string       `json:"version"`
	Title      string       `json:"title"`
	Words      string       `json:"words"`
	Lane       string       `json:"lane"`
	Priority   *string      `json:"priority"`
	Created    string       `json:"created"`
	Archived   *string      `json:"archived"`
	Agent      *string      `json:"agent"`
	DependsOn  []string     `json:"depends_on"`
	Slices     []boardSlice `json:"slices"`
	Checks     []boardCheck `json:"checks"`
	Unnamed    []string     `json:"unnamed_checks"`
	OwnedPaths []string     `json:"owned_paths"`
	Unreadable string       `json:"unreadable,omitempty"`
}

// Every card of the kitchen's namespace at tip, read with the card library's own reader.
func boardCards(ctx context.Context, host initHost, plans initCheckout, namespace, tip string) ([]boardCard, error) {
	dir := ".plans/" + namespace
	listed, err := initLandingRefRead(ctx, plans, "ls-tree", "-r", tip, "--", dir)
	if err != nil {
		return nil, err
	}
	records := map[string]map[string]string{}
	for _, line := range strings.Split(strings.TrimSpace(listed), "\n") {
		meta, name, ok := strings.Cut(line, "\t")
		fields := strings.Fields(meta)
		rest, inside := strings.CutPrefix(name, dir+"/")
		area, file, _ := strings.Cut(rest, "/")
		card, isCard := strings.CutPrefix(file, "cards/")
		if !ok || !inside || len(fields) != 3 || fields[1] != "blob" || chefReservedArea(area) || !isCard || !strings.HasSuffix(card, ".md") || strings.Contains(card, "/") {
			continue
		}
		text, err := initLandingRefRead(ctx, plans, "cat-file", "blob", fields[2])
		if err != nil {
			return nil, err
		}
		records[name] = map[string]string{"text": text, "blob": fields[2]}
	}
	input, _ := json.Marshal(map[string]any{"dir": dir, "records": records})
	cmd, err := installedProjectCommand(ctx, host, "plans-board")
	if err != nil {
		return nil, err
	}
	cmd.Stdin = strings.NewReader(string(input))
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("the card reader could not run: %w", err)
	}
	var board struct {
		Cards   []boardCard `json:"cards"`
		Refused *refusal    `json:"refused"`
	}
	if err := json.Unmarshal(out, &board); err != nil {
		return nil, fmt.Errorf("the card reader answered %q", out)
	}
	if board.Refused != nil {
		return nil, *board.Refused
	}
	return board.Cards, nil
}

// What a card's admission rests on, read once per call: the grant, its check list, the approval and every card's lane.
type admissionBasis struct {
	grant    *bindingScopeRequest
	checks   checkList
	listErr  error
	approval string
	lanes    map[string]string
	chef     string
	admitted map[string]admission
}

func admissionBasisRead(ctx context.Context, c chefCall, cards []boardCard) admissionBasis {
	basis := admissionBasis{grant: c.binding.Managed, lanes: map[string]string{}, chef: c.actor.Installation, admitted: map[string]admission{}}
	for _, card := range cards {
		basis.lanes[card.ID] = card.Lane
		var a admission
		if found, _ := recordRead(admissionFile(c.code, card.ID), &a); found {
			basis.admitted[card.ID] = a
		}
	}
	if basis.grant != nil {
		basis.checks, basis.listErr = checkListAt(ctx, c.code, basis.grant.CheckRevision)
	}
	if digest, err := fileDigest(approvalRecordPath(c.code)); err == nil {
		basis.approval = digest
	}
	return basis
}

// Each reason the card cannot be admitted for slice now, or none. An empty slice checks the card for any of its slices.
func (basis admissionBasis) reasons(card boardCard, slice string) []string {
	if card.Unreadable != "" {
		return []string{"the card cannot be read: " + card.Unreadable}
	}
	var why []string
	switch {
	case card.Archived != nil:
		why = append(why, "the card is archived")
	case card.Lane == "doing":
		if a, ok := basis.admitted[card.ID]; !ok || a.ExecutiveChef != basis.chef {
			why = append(why, "the card is in Doing with no admission record naming this executive chef")
		}
	case card.Lane != "ready":
		why = append(why, "the card is in "+card.Lane+", not Ready")
	}
	if basis.grant == nil || !slices.Contains(basis.grant.Actions, "open") {
		why = append(why, "the checkout grant does not allow open")
	}
	if basis.approval == "" {
		why = append(why, "the kitchen has no outcome approval")
	}
	if basis.listErr != nil {
		why = append(why, basis.listErr.Error())
	}
	for _, ch := range card.Checks {
		if bad := basis.checks.Invalid[ch.ID]; bad != "" {
			why = append(why, "check "+ch.ID+" is an invalid entry of the check list: "+bad)
		} else if _, ok := basis.checks.Valid[ch.ID]; !ok && basis.listErr == nil {
			why = append(why, "check "+ch.ID+" names no entry in the check list")
		}
	}
	for _, item := range card.Unnamed {
		why = append(why, "command check "+item+" names no entry in the check list")
	}
	if len(card.OwnedPaths) == 0 {
		why = append(why, "the card owns no path")
	}
	for _, p := range card.OwnedPaths {
		if basis.grant == nil || !grantHolds(basis.grant.Paths, p) {
			why = append(why, "owned path "+p+" is outside the checkout grant")
		}
	}
	if slice != "" && !slices.ContainsFunc(card.Slices, func(s boardSlice) bool { return s.ID == slice }) {
		why = append(why, "the card's slice list does not hold "+slice)
	}
	for _, dep := range card.DependsOn {
		if lane, ok := basis.lanes[dep]; !ok {
			why = append(why, "it depends on "+dep+", which is not a card")
		} else if lane != "done" {
			why = append(why, "it depends on "+dep+", which is in "+lane)
		}
	}
	return why
}

// Whether a granted path set holds p: a granted folder holds everything under it.
func grantHolds(grant []string, p string) bool {
	return slices.ContainsFunc(grant, func(g string) bool { return p == g || strings.HasPrefix(p, strings.TrimSuffix(g, "/")+"/") })
}

// read_board {lanes}: the cards in those lanes at the plans branch's tip, each with its words, slices, checks and
// owned paths, and whether it can be admitted, with why not.
func chefReadBoard(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Lanes []string `json:"lanes"`
	}
	if err := chefFields(input, &req, "lanes"); err != nil {
		return nil, err
	}
	for _, lane := range req.Lanes {
		if lane == "review" {
			return nil, chefRefusal{"level", "The review lane arrives with jstack level 3", "Read ready and doing."}
		}
		if lane != "ready" && lane != "doing" {
			return nil, chefRefusal{"bad-request", lane + " is not a lane read_board reads", "Read ready and doing."}
		}
	}
	dest, err := chefPlans(ctx, c)
	if err != nil {
		return nil, err
	}
	tip, err := chefTip(ctx, dest)
	if err != nil {
		return nil, err
	}
	cards, err := boardCards(ctx, c.host, dest.Plans, c.binding.Binding.Namespace, tip)
	if err != nil {
		return nil, err
	}
	basis := admissionBasisRead(ctx, c, cards)
	out := []map[string]any{}
	for _, card := range cards {
		if !slices.Contains(req.Lanes, card.Lane) || card.Archived != nil {
			continue
		}
		deps := []map[string]string{}
		for _, d := range card.DependsOn {
			deps = append(deps, map[string]string{"card": d, "lane": basis.lanes[d]})
		}
		checks := []map[string]string{}
		for _, ch := range card.Checks {
			checks = append(checks, map[string]string{"id": ch.ID, "slice": ch.Slice})
		}
		reasons := basis.reasons(card, "")
		var adm any
		if a, ok := basis.admitted[card.ID]; ok {
			adm = a
		}
		out = append(out, map[string]any{"id": card.ID, "version": card.Version, "title": card.Title, "words": card.Words, "lane": card.Lane,
			"priority": card.Priority, "created": card.Created, "depends_on": deps, "slices": nonNil(card.Slices), "checks": checks,
			"owned_paths": nonNil(card.OwnedPaths), "admission": adm, "admissible": len(reasons) == 0, "reasons": nonNil(reasons)})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i]["id"].(string) < out[j]["id"].(string) })
	return chefDone("", "", map[string]any{"tip": tip, "cards": out}), nil
}

func nonNil[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	return s
}
