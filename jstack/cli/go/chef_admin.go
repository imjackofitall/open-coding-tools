package main

// The chef's level 1 admin verbs, each one signed envelope run as one operation (specifications/jstack/api-contract.md,
// "Protected writes" and the level 1 route manifest): jstack binding sign, binding scope and binding revoke, approve
// spec, destinations set, events reset, and hooks --runtime git. jstack init's signed forms are in chef_init.go.

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Where a chef verb runs: the kitchen's main checkout and the owner account folder.
type chefPlace struct {
	ctx     context.Context
	code    initCheckout
	account string
	// The installation, for a verb that reads the board with the card library's reader.
	host initHost
}

func (c chefPlace) kitchenRoute(verb, destination string) chefRoute {
	return chefRoute{Verb: verb, Destination: destination, Records: opKitchenDir(c.code), Kitchen: &c.code, Stranded: c.stranded}
}

// The route of a stranded chef operation whose effects pass under the event log lock alone, built from its record so
// any later chef call recovers it first. The Plans writer's routes recover under the plans lock instead
// (plansWriter.locked), the cutover's switch under the old source lock, and Git hooks with its adoption journal, so
// they are not here.
func (c chefPlace) stranded(rec opRecord) (chefRoute, bool) {
	b, err := bindingRead(c.code)
	if err != nil {
		return chefRoute{}, false
	}
	grants := filepath.Join(c.account, "grants")
	var r chefRoute
	switch {
	case rec.Route == "binding sign":
		var req bindingRequest
		json.Unmarshal(rec.Request, &req)
		r = c.bindingSign(req.Namespace)
	case b == nil:
		return chefRoute{}, false
	case rec.Route == "binding scope":
		r = c.bindingScope(b)
	case rec.Route == "binding revoke":
		r = c.bindingRevoke(b)
	case rec.Route == "approve spec":
		r = c.approveSpec(b)
	case rec.Route == "events reset":
		r = c.eventsReset(b)
	case rec.Route == "init image":
		// Before its commit point it needs the owner-signed approval, which the record does not hold; once staged, the
		// staged copy is it. Not staged yet and not marked, it is left for its repeat, which signs the approval again.
		var req initImageRequest
		json.Unmarshal(rec.Request, &req)
		staged, err := os.ReadFile(initStagedGrant(grants, req.Installation))
		if _, marked := os.Stat(filepath.Join(c.code.Common, initMarker)); err != nil && marked != nil {
			return chefRoute{}, false
		}
		r = c.initImage(b, grants, staged)
	case rec.Route == "init remove":
		r = c.initRemove(b, grants)
	default:
		return chefRoute{}, false
	}
	r.Stranded = nil
	return r, r.Destination == rec.Destination
}

// The binding's state after an operation, as each binding verb answers it.
func (c chefPlace) bindingResult(opRecord) any {
	b, err := bindingRead(c.code)
	if err != nil || b == nil {
		return map[string]any{"error": "the binding is unreadable"}
	}
	return map[string]any{"binding": b.Digest, "kitchen": b.Binding.Kitchen, "state": b.State, "generation": b.Generation}
}

// The current binding of a kitchen, which a verb on an existing binding needs, refused when there is none.
func (c chefPlace) currentBinding() (*bindingFile, error) {
	b, err := bindingRead(c.code)
	if err != nil {
		return nil, refuse("bad-binding", err.Error(), "Sign the binding again with jstack binding sign.")
	}
	if b == nil {
		return nil, refuse("not-a-kitchen", c.code.Root+" has no binding", "Sign one with jstack binding sign in the kitchen's main checkout.")
	}
	return b, nil
}

// jstack binding sign: writes the binding, pending.
func (c chefPlace) bindingSign(namespace string) chefRoute {
	r := c.kitchenRoute("binding sign", kitchenID(c.code, namespace))
	r.Result = c.bindingResult
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		var req bindingRequest
		if err := strictDecode(e.Request, &req); err != nil {
			return chefPrepared{}, refuse("bad-request", "The binding request must hold exactly the binding's fields", "Run jstack binding sign with every option it names.")
		}
		if req.Namespace != namespace {
			return chefPrepared{}, refuse("wrong-destination", "The request's namespace is not the one its destination names", "Sign the binding again.")
		}
		existing, err := bindingRead(c.code)
		if err != nil {
			return chefPrepared{}, refuse("bad-binding", err.Error(), "Repair .git/jstack/binding.json, or move it aside, then sign again.")
		}
		if !committed {
			if err := bindingCheck(c.ctx, c.code, c.account, req, "planning-only", "fixture"); err != nil {
				return chefPrepared{}, err
			}
		}
		return c.bindingWrite(existing, e, signed)
	}
	return r
}

func (c chefPlace) bindingWrite(b *bindingFile, e chefEnvelopeSigned, signed json.RawMessage) (chefPrepared, error) {
	next, err := bindingApply(b, e, signed)
	if err != nil {
		return chefPrepared{}, err
	}
	data, err := bindingMarshal(*next)
	if err != nil {
		return chefPrepared{}, err
	}
	return chefPrepared{Effects: []chefEffect{chefFileEffect(bindingRecordPath(c.code.Common), data)}}, nil
}

// jstack binding scope: the checkout grant, as the binding's managed scope, raising its generation.
func (c chefPlace) bindingScope(b *bindingFile) chefRoute {
	r := c.kitchenRoute("binding scope", b.Binding.Kitchen)
	r.Result = c.bindingResult
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		current, err := c.currentBinding()
		if err != nil {
			return chefPrepared{}, err
		}
		var req bindingScopeRequest
		if err := strictDecode(e.Request, &req); err != nil {
			return chefPrepared{}, refuse("bad-request", "The scope request must hold exactly binding, paths, actions and check_revision", "Run jstack binding scope.")
		}
		if !committed {
			if err := c.checkScope(current, req); err != nil {
				return chefPrepared{}, err
			}
		}
		return c.bindingWrite(current, e, signed)
	}
	return r
}

var managedActions = []string{"open", "gates", "review", "land", "publish", "repair", "verify"}

// A managed scope's paths are repository paths, its actions are the managed actions, and its check revision is a
// full commit on the integration ref.
func (c chefPlace) checkScope(b *bindingFile, req bindingScopeRequest) error {
	bad := func(why string) error {
		return refuse("bad-scope", why, "Name repository paths, actions from "+strings.Join(managedActions, ", ")+", and a full commit on the integration ref.")
	}
	if len(req.Paths) == 0 || len(req.Actions) == 0 {
		return bad("A managed scope needs at least one path and one action")
	}
	for _, p := range req.Paths {
		if p == "" || filepath.IsAbs(p) || filepath.Clean(p) != p || p == ".." || strings.HasPrefix(p, "../") || strings.HasPrefix(p, ".git") || strings.HasPrefix(p, ".plans") {
			return bad(p + " is not a repository path a managed scope can grant")
		}
	}
	for _, a := range req.Actions {
		if !contains(managedActions, a) {
			return bad(a + " is not a managed action")
		}
	}
	tip, err := initLandingRefRead(c.ctx, c.code, "rev-parse", "--verify", "-q", b.Binding.IntegrationRef)
	if !initCommitID.MatchString(req.CheckRevision) || err != nil ||
		initLandingRefGit(c.ctx, c.code, "merge-base", "--is-ancestor", req.CheckRevision, strings.TrimSpace(tip)).Run() != nil {
		return bad("The check revision must be a full commit on " + b.Binding.IntegrationRef)
	}
	return nil
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// jstack binding revoke: stops every operation of the kitchen that has not reached its commit point, since each
// checks the binding again before every effect up to it. One kitchen event, revoked.
func (c chefPlace) bindingRevoke(b *bindingFile) chefRoute {
	r := c.kitchenRoute("binding revoke", b.Binding.Kitchen)
	r.Result = c.bindingResult
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		current, err := c.currentBinding()
		if err != nil {
			return chefPrepared{}, err
		}
		p, err := c.bindingWrite(current, e, signed)
		p.Events = []event{{Kind: "kitchen", Subject: current.Binding.Kitchen, Outcome: "revoked", Record: "binding", Final: true}}
		return p, err
	}
	return r
}

// The outcome approval in today's one-spec form, beside spec-card-outcome.json, which the one-card publish route keeps
// reading until level 4.
type approvalRequest struct {
	Spec         string `json:"spec"`
	Revision     string `json:"revision"`
	Requirements string `json:"requirements"`
}

func approvalRecordPath(code initCheckout) string {
	return filepath.Join(code.Common, "jstack", "outcome-approval.json")
}

// jstack approve spec: one spec's requirement lines at one revision on the integration ref.
func (c chefPlace) approveSpec(b *bindingFile) chefRoute {
	r := c.kitchenRoute("approve spec", b.Binding.Kitchen)
	r.Result = func(rec opRecord) any {
		var req approvalRequest
		json.Unmarshal(rec.Request, &req)
		return map[string]string{"spec": req.Spec, "revision": req.Revision, "requirements": req.Requirements}
	}
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		var req approvalRequest
		if err := strictDecode(e.Request, &req); err != nil {
			return chefPrepared{}, refuse("bad-request", "The approval must hold exactly spec, revision and requirements", "Run jstack approve spec.")
		}
		if !committed {
			current, err := kitchenResolve(c.ctx, c.code, c.account)
			if err != nil {
				return chefPrepared{}, err
			}
			digest, err := specRequirements(c.ctx, c.code, current.Binding.IntegrationRef, req.Spec, req.Revision)
			if err != nil {
				return chefPrepared{}, err
			}
			if digest != req.Requirements {
				return chefPrepared{}, refuse("requirements-changed", "The spec's requirement lines at "+req.Revision+" are not the ones signed",
					"Read the spec at that revision again, then approve what it says.")
			}
		}
		data, _ := json.MarshalIndent(map[string]any{"approval": req, "signed": signed}, "", "  ")
		return chefPrepared{Effects: []chefEffect{chefFileEffect(approvalRecordPath(c.code), append(data, '\n'))}}, nil
	}
	return r
}

var specFence = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})\\s*(\\S*)")

// The digest of a spec's requirement lines at a revision on the integration ref: every line inside its requirements
// blocks, in order, joined by newlines.
func specRequirements(ctx context.Context, code initCheckout, ref, spec, revision string) (string, error) {
	bad := func(why string) (string, error) {
		return "", refuse("bad-spec", why, "Name a Markdown spec committed at a full commit on the integration ref.")
	}
	if spec == "" || filepath.IsAbs(spec) || filepath.Clean(spec) != spec || strings.HasPrefix(spec, "../") || !initCommitID.MatchString(revision) {
		return bad("The spec must be a repository path and the revision a full commit")
	}
	tip, err := initLandingRefRead(ctx, code, "rev-parse", "--verify", "-q", ref)
	if err != nil || initLandingRefGit(ctx, code, "merge-base", "--is-ancestor", revision, strings.TrimSpace(tip)).Run() != nil {
		return bad(revision + " is not on " + ref)
	}
	text, err := initLandingRefRead(ctx, code, "cat-file", "blob", revision+":"+spec)
	if err != nil {
		return bad(spec + " is not a file at " + revision)
	}
	lines := slices.Concat(specBlocks(text)...)
	if len(lines) == 0 {
		return bad(spec + " has no requirements block at " + revision)
	}
	sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	return hex.EncodeToString(sum[:]), nil
}

// The lines inside each requirements block of a spec's text, block by block.
func specBlocks(text string) [][]string {
	var blocks [][]string
	fence, inside := "", false
	scan := bufio.NewScanner(strings.NewReader(text))
	scan.Buffer(make([]byte, 0, 64<<10), 1<<20)
	for scan.Scan() {
		line := scan.Text()
		m := specFence.FindStringSubmatch(line)
		switch {
		case fence == "" && m != nil:
			fence, inside = m[1], m[2] == "requirements"
			if inside {
				blocks = append(blocks, []string{})
			}
		case fence != "" && m != nil && strings.HasPrefix(m[1], fence[:1]) && len(m[1]) >= len(fence) && m[2] == "":
			fence, inside = "", false
		case inside:
			blocks[len(blocks)-1] = append(blocks[len(blocks)-1], line)
		}
	}
	return blocks
}

// jstack destinations set: the whole list of protected checkouts in the owner account.
func (c chefPlace) destinationsSet() chefRoute {
	r := chefRoute{Verb: "destinations set", Destination: opAccount, Records: filepath.Join(c.account, "operations")}
	r.Stranded = func(rec opRecord) (chefRoute, bool) {
		if rec.Route != "destinations set" {
			return chefRoute{}, false
		}
		stranded := c.destinationsSet()
		stranded.Stranded = nil
		return stranded, true
	}
	file := filepath.Join(c.account, destinationsFile)
	r.Result = func(rec opRecord) any {
		var req destinationsSetRequest
		json.Unmarshal(rec.Request, &req)
		return map[string]any{"destinations": req.Destinations}
	}
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		var req destinationsSetRequest
		if err := strictDecode(e.Request, &req); err != nil {
			return chefPrepared{}, refuse("bad-request", "The request must hold exactly destinations, each {kind, root, branch, identity}", "Run jstack destinations set.")
		}
		rows, err := destinationsRows(c.ctx, req)
		if err != nil {
			return chefPrepared{}, err
		}
		if !committed {
			current, err := destinationsRead(c.account)
			if err != nil {
				return chefPrepared{}, err
			}
			if err := c.ownsAll(append(current, rows...)); err != nil {
				return chefPrepared{}, err
			}
		}
		data, err := destinationsBytes(rows)
		if err != nil {
			return chefPrepared{}, err
		}
		// legacy-destination.ts adds rows only to an inventory whose first publication finished, as its marker says.
		// Writing the marker first is harmless to repeat; the list's replacement is the commit point.
		return chefPrepared{Effects: []chefEffect{chefFileEffect(file+".initialised", []byte{}), chefFileEffect(file, data)}, Commit: 1}, nil
	}
	return r
}

// The chef may set the list only when its key, the owner key of the checkout it runs in, is the owner key of every
// checkout the list names now or will name: a key that owns one checkout does not grant authority over another's.
func (c chefPlace) ownsAll(rows []destinationRow) error {
	mine, err := os.ReadFile(filepath.Join(c.code.Common, "jstack", "owner.pub"))
	if err != nil {
		return refuse("not-owner", "This checkout has no owner key", "Provision the owner key first.")
	}
	for _, row := range rows {
		theirs, err := os.ReadFile(filepath.Join(row.Common, "jstack", "owner.pub"))
		if err != nil || strings.TrimSpace(string(theirs)) != strings.TrimSpace(string(mine)) {
			return refuse("not-owner", row.Root+" is not owned by this checkout's owner key",
				"Run jstack destinations set from a checkout whose owner key owns every checkout in the old and new lists.")
		}
	}
	return nil
}

// jstack events reset: a new epoch for the kitchen's event log, its old events kept aside. The new epoch follows from
// the old one, so a reset finished by the next drain and the operation agree on it.
func (c chefPlace) eventsReset(b *bindingFile) chefRoute {
	r := c.kitchenRoute("events reset", b.Binding.Kitchen)
	r.Result = func(opRecord) any {
		// The operation holds the event log lock, so the epoch is read from its file, not through eventPlace.
		epoch, _ := eventReadEpoch(eventDir(c.code))
		return map[string]any{"epoch": epoch}
	}
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		if string(e.Request) != "{}" {
			return chefPrepared{}, refuse("bad-request", "events reset takes an empty request", "Run jstack events reset.")
		}
		if !committed {
			if _, err := kitchenResolve(c.ctx, c.code, c.account); err != nil {
				return chefPrepared{}, err
			}
		}
		dir := eventDir(c.code)
		current, err := eventReadEpoch(dir)
		if err != nil {
			return chefPrepared{}, err
		}
		after, _ := json.Marshal(eventNextEpoch(current))
		effect := chefFileEffect(filepath.Join(dir, "epoch"), after)
		// The operation holds the event log lock, so this view of the log may reset it.
		effect.Do = func() error { return eventReset(&eventLog{Dir: dir, Epoch: current, Notice: eventNoticePath(c.code)}) }
		return chefPrepared{Effects: []chefEffect{effect}}, nil
	}
	return r
}

// The time a verb signs, which a test fixes.
var chefNow = time.Now
