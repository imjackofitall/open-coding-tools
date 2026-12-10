package main

// Chiperus's card writes (specifications/chiperus/spec-to-cards.md, "Write the cards" and "Admit to Ready"):
// publish_cards writes a menu's cards to Ideas in one plans commit, and admit_card moves one to Ready while what it was
// written as still holds. Both are signed as the executive chef and need the outcome approval and the checkout grant.
//
// The menu is the record of what publish_cards wrote. Each card's entry holds its key, the requirements it serves, the
// requirement each check proves, what Chiperus asked for and the card's snapshot, each part a digest. A ready-to-build
// record sits beside the menus at menus/ready/<card>.json.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"
)

type stcSlice struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Words string `json:"words"`
}

// One check of a card and the requirement or Craft rule it proves. Slice is empty for a card's only slice.
type stcCheck struct {
	ID          string `json:"id"`
	Requirement string `json:"requirement"`
	Slice       string `json:"slice"`
}

// A card as publish_cards takes it. DependsOn names cards by ID, or by the key of another card of the menu.
type stcCard struct {
	Key          string     `json:"key"`
	Title        string     `json:"title"`
	Words        string     `json:"words"`
	Requirements []string   `json:"requirements"`
	Slices       []stcSlice `json:"slices"`
	DependsOn    []string   `json:"depends_on"`
	OwnedPaths   []string   `json:"owned_paths"`
	Checks       []stcCheck `json:"checks"`
}

// The fields of a card, a slice and a check, each required, as Chiperus's contract has it.
var stcCardKeys = []string{"key", "title", "words", "requirements", "slices", "depends_on", "owned_paths", "checks"}

// A requirement as a spec's requirements block holds it.
type stcRequirement struct {
	ID     string `json:"id"`
	When   string `json:"when"`
	Then   string `json:"then"`
	Test   string `json:"test"`
	Status string `json:"status"`
}

// What an approval of r covers: its ID and its text, its when and then.
func (r stcRequirement) digest() string { return sumOf(r.ID, r.When, r.Then) }

// A card's parts, each a digest: as Chiperus asked for them, or as the card holds them. The title is kept so her
// retitle reaches the card, but is not part of the snapshot admission compares.
type stcParts struct {
	Title      string `json:"title,omitempty"`
	Words      string `json:"words"`
	Slices     string `json:"slices"`
	DependsOn  string `json:"depends_on"`
	Checks     string `json:"checks"`
	OwnedPaths string `json:"owned_paths"`
}

// The card's snapshot: its parts and the approval of each requirement it serves.
type stcSnapshot struct {
	stcParts
	Approvals map[string]string `json:"approvals"`
}

// One card of a menu: what the menu reader needs, then what publish_cards wrote it as.
type stcEntry struct {
	ID           string       `json:"id"`
	Title        string       `json:"title"`
	Slices       []any        `json:"slices"`
	DependsOn    []string     `json:"dependsOn,omitempty"`
	Key          string       `json:"key,omitempty"`
	Requirements []string     `json:"requirements,omitempty"`
	Checks       []stcCheck   `json:"checks,omitempty"`
	Asked        *stcParts    `json:"asked,omitempty"`
	Snapshot     *stcSnapshot `json:"snapshot,omitempty"`
}

var (
	stcKey    = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	stcMenuID = regexp.MustCompile(`^[A-Z][A-Z0-9]*[0-9]$`)
	stcMenuFn = regexp.MustCompile(`^([A-Z][A-Z0-9]*[0-9])-[a-z0-9]+(?:-[a-z0-9]+)*\.md$`)
	stcFront  = regexp.MustCompile(`(?s)^---\r?\n(.*?)\r?\n---[\t ]*(?:\r?\n|$)`)
	stcPrefix = regexp.MustCompile(`(?m)^prefix:[\t ]*["']?([A-Z][A-Z0-9]*)["']?[\t ]*$`)
	craftRule = regexp.MustCompile(`^C-[A-Z]+-[1-9][0-9]*$`)
	stcBare   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_-]*$`)
)

func stcDigest(v any) string {
	data, _ := json.Marshal(v)
	return contentDigest(data)
}

func sortedSet(s []string) []string {
	out := slices.Clone(nonNil(s))
	slices.Sort(out)
	return slices.Compact(out)
}

// Whether raw is an object holding exactly keys.
func stcExact(raw json.RawMessage, keys ...string) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || len(fields) != len(keys) {
		return false
	}
	for _, k := range keys {
		if _, ok := fields[k]; !ok {
			return false
		}
	}
	return true
}

// publish_cards' cards, each holding exactly its fields, and each slice and check its own.
func stcCardsOf(raws []json.RawMessage) ([]stcCard, error) {
	bad := chefRefusal{"bad-request", "Each card must hold exactly " + strings.Join(stcCardKeys, ", ") + "; each slice exactly id, title, words; each check exactly id, requirement, slice",
		"Send every field the route names, and no other."}
	cards := make([]stcCard, 0, len(raws))
	for _, raw := range raws {
		var parts struct{ Slices, Checks []json.RawMessage }
		if !stcExact(raw, stcCardKeys...) || json.Unmarshal(raw, &parts) != nil {
			return nil, bad
		}
		for _, s := range parts.Slices {
			if !stcExact(s, "id", "title", "words") {
				return nil, bad
			}
		}
		for _, ch := range parts.Checks {
			if !stcExact(ch, "id", "requirement", "slice") {
				return nil, bad
			}
		}
		var card stcCard
		if chefDecode(raw, &card) != nil {
			return nil, bad
		}
		cards = append(cards, card)
	}
	return cards, nil
}

// What publish_cards and admit_card check against: the checkout grant, its card check list, and the requirements the
// outcome approval covers.
type stcBasis struct {
	grant    *bindingScopeRequest
	list     checkList
	listErr  error
	approved map[string]stcRequirement
	approval error
}

func stcBasisRead(ctx context.Context, c chefCall) stcBasis {
	s := stcBasis{grant: c.binding.Managed}
	if s.grant != nil {
		s.list, s.listErr = checkListAt(ctx, c.code, s.grant.CheckRevision)
	}
	s.approved, s.approval = stcApproved(ctx, c)
	return s
}

// The requirements the kitchen's outcome approval covers, as its spec's requirements blocks hold them at its pinned
// revision. Until per-requirement approvals arrive, the approval is today's one-spec form from jstack approve spec.
// Its record is believed only as the chef signed it, for this kitchen, and only while its digest is the spec's.
func stcApproved(ctx context.Context, c chefCall) (map[string]stcRequirement, error) {
	var rec struct {
		Approval approvalRequest `json:"approval"`
		Signed   json.RawMessage `json:"signed"`
	}
	found, err := recordRead(approvalRecordPath(c.code), &rec)
	if err != nil || !found {
		return nil, errors.New("the kitchen has no outcome approval")
	}
	unsigned := errors.New("the outcome approval is not the one the chef signed")
	var wire chefSignedWire
	if json.Unmarshal(rec.Signed, &wire) != nil {
		return nil, unsigned
	}
	e, err := chefSigned(c.code, rec.Signed, "approve spec", time.Unix(wire.Envelope.Time, 0))
	var signed approvalRequest
	if err != nil || e.Destination != c.kitchen() || strictDecode(e.Request, &signed) != nil || signed != rec.Approval {
		return nil, unsigned
	}
	a := rec.Approval
	if digest, err := specRequirements(ctx, c.code, c.binding.Binding.IntegrationRef, a.Spec, a.Revision); err != nil || digest != a.Requirements {
		return nil, errors.New("the approved spec's requirements at " + a.Revision + " are not the ones the chef signed")
	}
	text, err := initLandingRefRead(ctx, c.code, "cat-file", "blob", a.Revision+":"+a.Spec)
	if err != nil {
		return nil, errors.New("the approved spec " + a.Spec + " is not a file at " + a.Revision)
	}
	// Every block in one read: a YAML list whose items are the blocks.
	var doc strings.Builder
	for _, block := range specBlocks(text) {
		doc.WriteString("-\n")
		for _, line := range block {
			doc.WriteString("  " + line + "\n")
		}
	}
	var blocks []struct {
		Items []stcRequirement `json:"items"`
	}
	if err := installedYAML(ctx, c.host, doc.String(), &blocks); err != nil {
		return nil, fmt.Errorf("the requirements of the approved spec %s cannot be read: %v", a.Spec, err)
	}
	approved := map[string]stcRequirement{}
	for _, b := range blocks {
		for _, r := range b.Items {
			approved[r.ID] = r
		}
	}
	return approved, nil
}

// One YAML document read with the installed front matter decoder, its value decoded into out.
func installedYAML(ctx context.Context, host initHost, text string, out any) error {
	data, err := json.Marshal(text)
	if err != nil {
		return err
	}
	var reply struct {
		Value json.RawMessage `json:"value"`
		Error string          `json:"error"`
	}
	if err := (projectPublisher{host: host}).run(ctx, "orders-yaml", bytes.NewReader(data), &reply); err != nil {
		return err
	}
	if reply.Error != "" {
		return errors.New(reply.Error)
	}
	return json.Unmarshal(reply.Value, out)
}

// Each reason a card serving requirements, with checks and owned paths, cannot be written or admitted: no outcome
// approval for a requirement it serves (R-STC-2), a check that is not in the check list or proves neither an approved
// requirement nor a Craft rule, or that does not run a tested requirement's test, and an owned path outside the grant
// (R-STC-6).
func (s stcBasis) reasons(requirements []string, checks []stcCheck, paths []string) []string {
	var why []string
	switch {
	case s.grant == nil:
		why = append(why, "the kitchen has no checkout grant")
	case !slices.Contains(s.grant.Actions, "publish"):
		why = append(why, "the checkout grant does not allow publish")
	}
	if s.approval != nil {
		why = append(why, s.approval.Error())
	}
	if s.listErr != nil {
		why = append(why, s.listErr.Error())
	}
	if len(requirements) == 0 {
		why = append(why, "it serves no requirement")
	}
	for _, r := range requirements {
		if !craftRule.MatchString(r) && s.approval == nil && s.approved[r].ID == "" {
			why = append(why, r+" has no outcome approval")
		}
	}
	if len(checks) == 0 {
		why = append(why, "it has no check")
	}
	for _, ch := range checks {
		entry, listed := s.list.Valid[ch.ID]
		test := s.approved[ch.Requirement].Test
		switch {
		case s.grant == nil || s.listErr != nil:
		case s.list.Invalid[ch.ID] != "":
			why = append(why, "check "+ch.ID+" is an invalid entry of the check list: "+s.list.Invalid[ch.ID])
		case !listed:
			why = append(why, "check "+ch.ID+" is not in the check list at the grant's check revision")
		case !slices.Contains(requirements, ch.Requirement):
			why = append(why, "check "+ch.ID+" proves "+ch.Requirement+", which the card does not serve")
		case craftRule.MatchString(ch.Requirement):
			if entry.Rule != ch.Requirement {
				why = append(why, "check "+ch.ID+" does not detect Craft rule "+ch.Requirement)
			}
		case test != "" && entry.Proves != test:
			why = append(why, "check "+ch.ID+" does not run "+ch.Requirement+"'s test, "+test)
		}
	}
	if len(paths) == 0 {
		why = append(why, "it owns no path")
	}
	for _, p := range paths {
		if !repoPath(p) || s.grant == nil || !grantHolds(s.grant.Paths, p) {
			why = append(why, "owned path "+p+" is outside the checkout grant")
		}
	}
	return why
}

// A card's checks as the board holds them, each with the requirement it proves by source, matched by ID and slice. A
// source check naming no slice matches the card's only slice.
func stcChecksOf(card boardCard, source []stcCheck) []stcCheck {
	used := make([]bool, len(source))
	out := []stcCheck{}
	for _, bc := range card.Checks {
		ch := stcCheck{ID: bc.ID, Slice: bc.Slice}
		for i, s := range source {
			if !used[i] && s.ID == bc.ID && (s.Slice == bc.Slice || s.Slice == "" && len(card.Slices) == 1) {
				used[i], ch.Requirement = true, s.Requirement
				break
			}
		}
		out = append(out, ch)
	}
	return out
}

// A card's snapshot (spec-to-cards.md, "Write the cards"): its title, words, declared slices, dependsOn cards, checks
// with the requirement each proves and every item naming no check, and owned paths, and the approval of each
// requirement it serves, or "" for one with none.
func stcSnapshotOf(card boardCard, checks []stcCheck, requirements []string, approved map[string]stcRequirement) stcSnapshot {
	declared := []stcSlice{}
	if card.SlicesDeclared {
		for _, s := range card.Slices {
			declared = append(declared, stcSlice{s.ID, s.Title, s.Words})
		}
	}
	held := struct {
		Named     []stcCheck `json:"named"`
		Unchecked []string   `json:"unchecked"`
	}{checks, nonNil(card.Unchecked)}
	snap := stcSnapshot{stcParts{stcDigest(card.Title), stcDigest(card.Words), stcDigest(declared), stcDigest(nonNil(card.DependsOn)), stcDigest(held), stcDigest(sortedSet(card.OwnedPaths))}, map[string]string{}}
	for _, r := range requirements {
		if !craftRule.MatchString(r) {
			snap.Approvals[r] = ""
			if a, ok := approved[r]; ok {
				snap.Approvals[r] = a.digest()
			}
		}
	}
	return snap
}

// What Chiperus asked for, part by part, so a part she leaves as it was keeps the chef's edit of it.
func stcAsked(card stcCard) stcParts {
	return stcParts{stcDigest(card.Title), stcDigest(card.Words), stcDigest(nonNil(card.Slices)), stcDigest(nonNil(card.DependsOn)), stcDigest(nonNil(card.Checks)), stcDigest(sortedSet(card.OwnedPaths))}
}

// The parts of a and b that differ, by name. Only a title missing from a, recorded before titles were, is taken as
// unchanged.
func stcChanged(a, b stcParts) []string {
	var out []string
	for _, p := range []struct{ name, a, b string }{
		{"title", a.Title, b.Title}, {"words", a.Words, b.Words}, {"slices", a.Slices, b.Slices}, {"dependsOn cards", a.DependsOn, b.DependsOn},
		{"checks", a.Checks, b.Checks}, {"owned paths", a.OwnedPaths, b.OwnedPaths},
	} {
		if p.a != p.b && !(p.name == "title" && p.a == "") {
			out = append(out, p.name)
		}
	}
	return out
}

// Why a card's snapshot no longer holds: each part but its title that changed, and each approval that is not the one
// it was written under (R-STC-5).
func stcStale(entry stcEntry, now stcSnapshot) []string {
	var why []string
	for _, p := range stcChanged(entry.Snapshot.stcParts, now.stcParts) {
		if p != "title" {
			why = append(why, "its "+p+" changed since it was written")
		}
	}
	for _, r := range slices.Sorted(maps.Keys(entry.Snapshot.Approvals)) {
		if now.Approvals[r] != entry.Snapshot.Approvals[r] {
			why = append(why, "the outcome approval of "+r+" is not the one it was written under")
		}
	}
	return why
}

// A menu: its file, its front matter but cards, each card's entry as written, and its body.
type stcMenu struct {
	Path  string
	Front map[string]json.RawMessage
	Cards []json.RawMessage
	Body  string
	Text  string
}

func (m stcMenu) entry(i int) stcEntry {
	var e stcEntry
	json.Unmarshal(m.Cards[i], &e)
	return e
}

// The menu's text: its key and title first, its other fields, then one line for each card, all as JSON, which YAML
// reads as it is.
func (m stcMenu) text() string {
	var b strings.Builder
	b.WriteString("---\n")
	keys := []string{"key", "title"}
	for k := range m.Front {
		if k != "key" && k != "title" {
			keys = append(keys, k)
		}
	}
	slices.Sort(keys[2:])
	for _, k := range keys {
		if v, ok := m.Front[k]; ok {
			name := k
			if !stcBare.MatchString(k) {
				quoted, _ := json.Marshal(k)
				name = string(quoted)
			}
			fmt.Fprintf(&b, "%s: %s\n", name, v)
		}
	}
	b.WriteString("cards:\n")
	for _, c := range m.Cards {
		fmt.Fprintf(&b, "  - %s\n", c)
	}
	b.WriteString("---\n")
	b.WriteString(m.Body)
	return b.String()
}

// Every menu file in the namespace's menus folder at tip.
func stcMenuFiles(ctx context.Context, plans initCheckout, dir, tip string) ([]string, error) {
	listed, err := initLandingRefRead(ctx, plans, "ls-tree", "--name-only", tip, "--", dir+"/menus/")
	if err != nil {
		return nil, err
	}
	var files []string
	for _, name := range strings.Fields(listed) {
		if stcMenuFn.MatchString(path.Base(name)) {
			files = append(files, name)
		}
	}
	return files, nil
}

// The menu at file, read whole.
func stcMenuRead(ctx context.Context, host initHost, plans initCheckout, tip, file string) (stcMenu, error) {
	m := stcMenu{Path: file}
	text, err := initLandingRefRead(ctx, plans, "cat-file", "blob", tip+":"+file)
	if err != nil {
		return m, err
	}
	front := stcFront.FindStringSubmatchIndex(text)
	if front == nil {
		return m, refuse("bad-menu", file+" has no front matter", "Fix the menu's front matter.")
	}
	if err := installedYAML(ctx, host, text[front[2]:front[3]], &m.Front); err != nil || m.Front == nil {
		return m, refuse("bad-menu", fmt.Sprintf("%s's front matter cannot be read: %v", file, err), "Fix the menu's front matter.")
	}
	if raw, ok := m.Front["cards"]; ok && json.Unmarshal(raw, &m.Cards) != nil {
		return m, refuse("bad-menu", file+"'s cards are not a list", "Fix the menu's front matter.")
	}
	delete(m.Front, "cards")
	m.Body, m.Text = text[front[1]:], text
	return m, nil
}

// The menu with ID id at tip, or a new one for it.
func stcMenuAt(ctx context.Context, host initHost, plans initCheckout, dir, tip, id string) (stcMenu, error) {
	files, err := stcMenuFiles(ctx, plans, dir, tip)
	if err != nil {
		return stcMenu{}, err
	}
	for _, f := range files {
		if stcMenuFn.FindStringSubmatch(path.Base(f))[1] == id {
			return stcMenuRead(ctx, host, plans, tip, f)
		}
	}
	key, _ := json.Marshal(id)
	title, _ := json.Marshal("Cards Chiperus wrote for " + id)
	return stcMenu{Path: dir + "/menus/" + id + "-cards.md", Front: map[string]json.RawMessage{"key": key, "title": title}}, nil
}

// The entry publish_cards wrote for card, from whichever menu at tip holds it.
func stcEntryOf(ctx context.Context, host initHost, plans initCheckout, dir, tip, card string) (stcEntry, bool, error) {
	files, err := stcMenuFiles(ctx, plans, dir, tip)
	if err != nil {
		return stcEntry{}, false, err
	}
	needle := `"id":"` + card + `"`
	for _, f := range files {
		text, err := initLandingRefRead(ctx, plans, "cat-file", "blob", tip+":"+f)
		if err != nil {
			return stcEntry{}, false, err
		}
		if !strings.Contains(text, needle) {
			continue
		}
		m, err := stcMenuRead(ctx, host, plans, tip, f)
		if err != nil {
			return stcEntry{}, false, err
		}
		for i := range m.Cards {
			if e := m.entry(i); e.ID == card && e.Snapshot != nil {
				return e, true, nil
			}
		}
	}
	return stcEntry{}, false, nil
}

// Whether area is a card area of the namespace at tip: not a reserved name, with a README naming its card prefix.
func stcIsArea(ctx context.Context, plans initCheckout, dir, tip, area string) bool {
	if area == "" || strings.Contains(area, "/") || chefReservedArea(area) {
		return false
	}
	readme, err := initLandingRefRead(ctx, plans, "cat-file", "blob", tip+":"+dir+"/"+area+"/README.md")
	return err == nil && stcPrefix.MatchString(readme)
}

// A check as its card item holds it, from its entry in the check list.
func stcItem(ch stcCheck, e checkEntry) map[string]any {
	item := map[string]any{"text": "Check " + ch.ID + " proves " + ch.Requirement, "check": ch.ID}
	if ch.Slice != "" {
		item["slice"] = ch.Slice
	}
	if e.Look != "" {
		item["how"], item["command"], item["why"] = "look", nil, e.Look
		return item
	}
	quoted := make([]string, len(e.Run))
	for i, a := range e.Run {
		quoted[i] = shellQuote(a)
	}
	item["how"], item["command"] = "command", strings.Join(quoted, " ")
	return item
}

// publish_cards {operation, area, menu, cards}: every card checked first, and one refusal refuses the call
// (R-STC-7). Then each card and the menu in one plans commit, the new cards in Ideas in the call's area, each card's
// snapshot in the menu. A key the menu already holds names the same card: a part Chiperus asks for as before keeps the
// chef's edit of it, a part only she changed is written, and a part both changed is refused as a conflict. A repeat
// links the same cards (R-STC-4).
func chefPublishCards(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Operation string            `json:"operation"`
		Area      string            `json:"area"`
		Menu      string            `json:"menu"`
		Cards     []json.RawMessage `json:"cards"`
	}
	if err := chefFields(input, &req, "operation", "area", "menu", "cards"); err != nil {
		return nil, err
	}
	cards, err := stcCardsOf(req.Cards)
	if err != nil {
		return nil, err
	}
	if req.Operation != c.op || !stcMenuID.MatchString(req.Menu) || len(cards) == 0 {
		return nil, chefRefusal{"bad-request", "publish_cards names its operation as the envelope does, a menu ID such as MGR1, and at least one card", "Send it again."}
	}
	return chefSlotWrite(ctx, c, "publish_cards", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		dest, err := chefPlans(ctx, c)
		if err != nil {
			return nil, nil, err
		}
		basis := stcBasisRead(ctx, c)
		commit, err := plansBrokerCommit(ctx, c.host, c.code, c.binding, rec.ID, 1, "chef", "Chiperus", c.now, func(w plansWriter, plans initCheckout, tip string) ([]plansFile, error) {
			return stcPublish(ctx, c, w, plans, dest.Namespace, tip, req.Area, req.Menu, cards, basis, rec.ID)
		})
		if err != nil {
			return nil, nil, err
		}
		reply, err := stcPublished(ctx, c, dest, commit, req.Menu, cards, rec.ID)
		return reply, nil, err
	})
}

// Each reason a card cannot be written as Chiperus sent it, before the plans are read.
func stcShape(card stcCard, n int, cards []stcCard) []string {
	var why []string
	if !stcKey.MatchString(card.Key) {
		why = append(why, "its key is not lower-case words joined by hyphens")
	} else if slices.ContainsFunc(cards[:n], func(x stcCard) bool { return x.Key == card.Key }) {
		why = append(why, "its key is used twice in the call")
	}
	if strings.TrimSpace(card.Title) == "" || strings.Contains(card.Title, "\n") {
		why = append(why, "its title is not one line")
	}
	var ids []string
	for _, s := range card.Slices {
		switch {
		case !chefOperation.MatchString(s.ID) || slices.Contains(ids, s.ID):
			why = append(why, "slice "+s.ID+" is not a slice ID, or is used twice")
		case strings.TrimSpace(s.Title) == "" || strings.Contains(s.Title, "\n"):
			why = append(why, "slice "+s.ID+"'s title is not one line")
		case strings.TrimSpace(s.Words) == "":
			why = append(why, "slice "+s.ID+" has no words")
		}
		ids = append(ids, s.ID)
	}
	for _, ch := range card.Checks {
		if ch.Slice != "" && !slices.Contains(ids, ch.Slice) {
			why = append(why, "check "+ch.ID+" names slice "+ch.Slice+", which the card does not have")
		}
	}
	return why
}

// The cards and menu a publish_cards call writes at tip, or a refusal naming every reason.
func stcPublish(ctx context.Context, c chefCall, w plansWriter, plans initCheckout, dir, tip, area, menuID string, cards []stcCard, basis stcBasis, op string) ([]plansFile, error) {
	board, err := boardCards(ctx, c.host, plans, c.binding.Binding.Namespace, tip)
	if err != nil {
		return nil, err
	}
	byID := map[string]boardCard{}
	for _, b := range board {
		byID[b.ID] = b
	}
	menu, err := stcMenuAt(ctx, c.host, plans, dir, tip, menuID)
	if err != nil {
		return nil, err
	}
	byKey := map[string]int{}
	for i := range menu.Cards {
		if e := menu.entry(i); e.Key != "" {
			byKey[e.Key] = i
		}
	}
	inCall := map[string]bool{}
	for _, card := range cards {
		inCall[card.Key] = true
	}
	var why []string
	if !stcIsArea(ctx, plans, dir, tip, area) {
		why = append(why, area+" is not an area of this kitchen's plans")
	}
	var mutations []plansMutation
	for n, card := range cards {
		bad := func(reason string) { why = append(why, fmt.Sprintf("card %d (%s): %s", n+1, card.Key, reason)) }
		for _, r := range append(stcShape(card, n, cards), basis.reasons(card.Requirements, card.Checks, card.OwnedPaths)...) {
			bad(r)
		}
		deps := []string{}
		for _, d := range card.DependsOn {
			switch i, known := byKey[d]; {
			case chefCard.MatchString(d) && byID[d].ID != "":
				deps = append(deps, d)
			case inCall[d] && !known:
				deps = append(deps, d)
			case known:
				deps = append(deps, menu.entry(i).ID)
			default:
				bad("it depends on " + d + ", which is neither a card nor a key of menu " + menuID)
			}
		}
		items := []map[string]any{}
		for _, ch := range card.Checks {
			items = append(items, stcItem(ch, basis.list.Valid[ch.ID]))
		}
		parts := map[string]any{"title": card.Title, "body": card.Words, "slices": nonNil(card.Slices), "dependsOn": deps, "checks": items, "owns": sortedSet(card.OwnedPaths)}
		m := plansMutation{Kind: "plan", By: "Chiperus", Key: card.Key, Plan: parts}
		i, known := byKey[card.Key]
		if !known {
			m.Area = area
			mutations = append(mutations, m)
			continue
		}
		e := menu.entry(i)
		cur, ok := byID[e.ID]
		if !ok || e.Asked == nil || e.Snapshot == nil {
			bad("menu " + menuID + " names its card " + e.ID + ", which is not on the board as publish_cards wrote it")
			continue
		}
		if cur.Area != area {
			bad("its card " + e.ID + " is in area " + cur.Area + ", not " + area)
		}
		// Each part keeps the chef's edit unless Chiperus asks for something new, which conflicts with his edit.
		theirs := stcSnapshotOf(cur, stcChecksOf(cur, e.Checks), nil, nil).stcParts
		ours, edited := stcChanged(*e.Asked, stcAsked(card)), stcChanged(e.Snapshot.stcParts, theirs)
		for _, p := range ours {
			if slices.Contains(edited, p) {
				bad("the chef changed its " + p + " since it was written, and this call changes them too")
			}
		}
		// New checks replace every item, so an item the chef added that names no check is never dropped, even once
		// the card was written again as before and the snapshot took it in.
		if slices.Contains(ours, "checks") && !slices.Contains(edited, "checks") {
			for _, item := range cur.Unchecked {
				bad("item " + item + ", which the chef added and names no check, would be dropped by this call's checks")
			}
		}
		for name, key := range map[string]string{"title": "title", "words": "body", "slices": "slices", "dependsOn cards": "dependsOn", "checks": "checks", "owned paths": "owns"} {
			if !slices.Contains(ours, name) {
				delete(parts, key)
			}
		}
		// A card asked for as before is linked as it is, in whatever lane it has reached.
		if len(ours) > 0 {
			m.Card, m.Version = json.RawMessage(`"`+e.ID+`"`), cur.Version
			mutations = append(mutations, m)
		}
	}
	if len(why) > 0 {
		return nil, refuse("not-publishable", "No card was written: "+strings.Join(why, "; "), "Fix what each reason names, then publish the cards again.")
	}
	var files []plansFile
	if len(mutations) > 0 {
		request, _ := json.Marshal(plansWriteRequest{mutations})
		if files, err = w.cards(chefEnvelopeSigned{Operation: op, Request: request, Time: c.now.Unix()}, plans, c.binding, tip); err != nil {
			return nil, err
		}
	}

	// Each card's snapshot, read back from what it now holds, into its entry of the menu.
	written := map[string]map[string]string{}
	for _, f := range files {
		written[f.Path] = map[string]string{"text": f.Text, "blob": ""}
	}
	after := map[string]boardCard{}
	if len(written) > 0 {
		read, err := boardRead(ctx, c.host, dir, written)
		if err != nil {
			return nil, err
		}
		for _, b := range read {
			after[b.ID] = b
		}
	}
	for n, card := range cards {
		var id string
		var source []stcCheck
		if i, known := byKey[card.Key]; known {
			e := menu.entry(i)
			id, source = e.ID, e.Checks
			if slices.Contains(stcChanged(*e.Asked, stcAsked(card)), "checks") {
				source = card.Checks
			}
		} else {
			id, source = files[slices.IndexFunc(files, func(f plansFile) bool { return f.Key == card.Key })].Subject, card.Checks
		}
		now, ok := after[id]
		if !ok {
			now = byID[id]
		}
		if now.Unreadable != "" {
			return nil, refuse("not-publishable", fmt.Sprintf("No card was written: card %d (%s) does not read back as a card: %s", n+1, card.Key, now.Unreadable),
				"Fix what the reason names, then publish the cards again.")
		}
		checks := stcChecksOf(now, source)
		snap := stcSnapshotOf(now, checks, card.Requirements, basis.approved)
		asked := stcAsked(card)
		entry, _ := json.Marshal(stcEntry{ID: id, Title: now.Title, Slices: []any{}, DependsOn: now.DependsOn, Key: card.Key,
			Requirements: card.Requirements, Checks: checks, Asked: &asked, Snapshot: &snap})
		if i, known := byKey[card.Key]; known {
			menu.Cards[i] = entry
		} else {
			menu.Cards = append(menu.Cards, entry)
		}
	}
	if text := menu.text(); text != menu.Text {
		outcome := "changed"
		if menu.Text == "" {
			outcome = "created"
		}
		files = append(files, plansFile{Path: menu.Path, Text: text, Kind: "menu", Subject: menuID, Outcome: outcome})
	}
	return files, nil
}

// publish_cards' answer at commit: each card of the call by its key, with its ID and version, from the menu there.
func stcPublished(ctx context.Context, c chefCall, dest chefDestination, commit, menuID string, cards []stcCard, op string) (json.RawMessage, error) {
	menu, err := stcMenuAt(ctx, c.host, dest.Plans, dest.Namespace, commit, menuID)
	if err != nil {
		return nil, err
	}
	out := []map[string]string{}
	for _, card := range cards {
		for i := range menu.Cards {
			if e := menu.entry(i); e.Key == card.Key {
				_, version, err := plansCardAt(ctx, dest.Plans, c.binding.Binding.Namespace, commit, e.ID)
				if err != nil {
					return nil, err
				}
				out = append(out, map[string]string{"key": card.Key, "id": e.ID, "version": version})
			}
		}
	}
	return chefDone(c.op, op, map[string]any{"commit": commit, "cards": out}), nil
}

// A ready-to-build record (craft/README.md, "Ready to build"): the card's requirements in the chef's words, each
// naming its check, written by one and reviewed by another. Nothing writes it yet: it is committed by hand.
type stcReady struct {
	Card         string `json:"card"`
	Writer       string `json:"writer"`
	Reviewer     string `json:"reviewer"`
	Requirements []struct {
		Words string `json:"words"`
		Check string `json:"check"`
	} `json:"requirements"`
}

// Why a card's ready-to-build record does not hold, when the card builds something the chef will look at: one of its
// checks is a look check, which the chef passes by looking (R-STC-8).
func stcReadyReasons(ctx context.Context, plans initCheckout, dir, tip string, card boardCard, list checkList) []string {
	looked := slices.ContainsFunc(card.Checks, func(ch boardCheck) bool { return list.Valid[ch.ID].Look != "" })
	if !looked {
		return nil
	}
	file := dir + "/menus/ready/" + card.ID + ".json"
	text, err := initLandingRefRead(ctx, plans, "cat-file", "blob", tip+":"+file)
	if err != nil {
		return []string{"it builds something the chef will look at and has no ready-to-build record, " + file}
	}
	var r stcReady
	if strictDecode([]byte(text), &r) != nil || r.Card != card.ID {
		return []string{"its ready-to-build record " + file + " is not {card, writer, reviewer, requirements} for " + card.ID}
	}
	var why []string
	if len(r.Requirements) == 0 {
		why = append(why, "its ready-to-build record lists no requirement")
	}
	for i, q := range r.Requirements {
		switch {
		case strings.TrimSpace(q.Words) == "":
			why = append(why, fmt.Sprintf("requirement %d of its ready-to-build record has no words", i+1))
		case q.Check == "":
			why = append(why, fmt.Sprintf("requirement %d of its ready-to-build record names no check", i+1))
		case !slices.ContainsFunc(card.Checks, func(ch boardCheck) bool { return ch.ID == q.Check }):
			why = append(why, fmt.Sprintf("requirement %d of its ready-to-build record names check %s, which the card does not have", i+1, q.Check))
		}
	}
	switch {
	case strings.TrimSpace(r.Reviewer) == "":
		why = append(why, "its ready-to-build record has no reviewer")
	case r.Reviewer == r.Writer:
		why = append(why, "its ready-to-build record was reviewed by its writer, "+r.Writer)
	}
	return why
}

// admit_card {operation, card, version}: moves a card publish_cards wrote from Ideas to Ready, only while its snapshot
// still matches (R-STC-5), no item on it names no check, and, for a card the chef will look at, its ready-to-build
// record holds (R-STC-8). Otherwise it is refused naming each part, and the board is untouched.
func chefAdmitCardRoute(ctx context.Context, c chefCall, input []byte) (json.RawMessage, error) {
	var req struct {
		Operation string `json:"operation"`
		Card      string `json:"card"`
		Version   string `json:"version"`
	}
	if err := chefFields(input, &req, "operation", "card", "version"); err != nil {
		return nil, err
	}
	if req.Operation != c.op || !chefCard.MatchString(req.Card) {
		return nil, chefRefusal{"bad-request", "admit_card names its operation as the envelope does, and a card", "Send it again."}
	}
	return chefSlotWrite(ctx, c, "admit_card", input, func(rec *opRecord) (json.RawMessage, func(), error) {
		dest, err := chefPlans(ctx, c)
		if err != nil {
			return nil, nil, err
		}
		basis := stcBasisRead(ctx, c)
		again := "Write the card again with publish_cards, then admit it at the version publish_cards answers."
		commit, err := plansBrokerCommit(ctx, c.host, c.code, c.binding, rec.ID, 1, "chef", "Chiperus", c.now, func(w plansWriter, plans initCheckout, tip string) ([]plansFile, error) {
			board, err := boardCards(ctx, c.host, plans, c.binding.Binding.Namespace, tip)
			if err != nil {
				return nil, err
			}
			i := slices.IndexFunc(board, func(x boardCard) bool { return x.ID == req.Card })
			if i < 0 {
				return nil, refuse("no-card", req.Card+" is not a card in this kitchen's plans", "Read the board again.")
			}
			card := board[i]
			entry, found, err := stcEntryOf(ctx, c.host, plans, dest.Namespace, tip, card.ID)
			if err != nil {
				return nil, err
			}
			checks := stcChecksOf(card, entry.Checks)
			now := stcSnapshotOf(card, checks, entry.Requirements, basis.approved)
			switch {
			case card.Version != req.Version:
				// Chiperus cannot read Ideas, so the changed version names what changed, and how to go on.
				why := card.ID + " changed since version " + req.Version
				if found {
					if parts := stcStale(entry, now); len(parts) > 0 {
						why += ": " + strings.Join(parts, "; ")
					}
				}
				return nil, refuse("conflict", why, again)
			case card.Archived != nil || card.Lane != "idea":
				return nil, refuse("not-idea", card.ID+" is not in Ideas", "Only a card in Ideas is admitted to Ready.")
			case !found:
				return nil, refuse("no-snapshot", card.ID+" has no snapshot: publish_cards did not write it", "Write it with publish_cards first.")
			}
			why := stcStale(entry, now)
			for _, item := range card.Unchecked {
				why = append(why, "item "+item+" names no check in the check list")
			}
			why = append(why, basis.reasons(entry.Requirements, checks, card.OwnedPaths)...)
			why = append(why, stcReadyReasons(ctx, plans, dest.Namespace, tip, card, basis.list)...)
			if len(why) > 0 {
				return nil, refuse("not-admissible", card.ID+" cannot be admitted: "+strings.Join(why, "; "), "Fix what each reason names, or "+strings.ToLower(again[:1])+again[1:])
			}
			request, _ := json.Marshal(map[string]any{"mutations": []any{map[string]any{"kind": "card", "card": card.ID, "version": card.Version, "by": "Chiperus",
				"actions": []any{map[string]string{"do": "move", "to": "ready"}}}}})
			files, err := w.cards(chefEnvelopeSigned{Operation: rec.ID, Request: request, Time: c.now.Unix()}, plans, c.binding, tip)
			for i := range files {
				files[i].Outcome = "admitted"
			}
			return files, err
		})
		if err != nil {
			return nil, nil, err
		}
		return chefDone(c.op, rec.ID, map[string]string{"commit": commit}), nil, nil
	})
}
