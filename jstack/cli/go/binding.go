package main

// The managed-project binding: the chef's signed record that makes a project a kitchen (specifications/jstack/plans.md,
// "Kitchen identity"). It is .git/jstack/binding.json in the code checkout's Git folder. The record keeps every chef
// envelope that shaped it, oldest first, so any reader can check each signature and work out the state again:
//
//	binding sign             pending       the request, by its digest the binding's ID
//	binding scope            (unchanged)   the managed scope, raising the checkout grant's generation
//	plans cutover, fence     switching
//	plans cutover, live      live          only a fixture binding at jstack level 1
//	binding revoke           revoked
//
// Today's spec-card-checkout.json stays beside it for the one-card publish route until level 4.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

var bindingNamespace = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)

// The request of jstack binding sign, by the spec's field names.
type bindingRequest struct {
	Kitchen        string `json:"kitchen"`
	Namespace      string `json:"namespace"`
	CodeRoot       string `json:"code_root"`
	CodeIdentity   string `json:"code_identity"`
	IntegrationRef string `json:"integration_ref"`
	PlansRoot      string `json:"plans_root"`
	PlansIdentity  string `json:"plans_identity"`
	PlansBranch    string `json:"plans_branch"`
	Scope          string `json:"scope"`
}

// The request of jstack binding scope: the checkout grant, as the binding's managed scope.
type bindingScopeRequest struct {
	Binding       string   `json:"binding"`
	Paths         []string `json:"paths"`
	Actions       []string `json:"actions"`
	CheckRevision string   `json:"check_revision"`
}

// The request of jstack binding revoke.
type bindingRevokeRequest struct {
	Binding string `json:"binding"`
}

// What the cutover's live step records: the old source, retired, at the revision the copy read.
type bindingRetired struct {
	Identity       string `json:"identity"`
	SourceRevision string `json:"source_revision"`
}

type bindingFile struct {
	State      string               `json:"state"`
	Binding    bindingRequest       `json:"binding"`
	Digest     string               `json:"digest"`
	Generation uint64               `json:"generation"`
	Managed    *bindingScopeRequest `json:"managed,omitempty"`
	Retired    *bindingRetired      `json:"retired,omitempty"`
	Signed     []json.RawMessage    `json:"signed"`
}

// The binding's ID: the digest of its signed request's canonical JSON.
func bindingDigest(canonical []byte) string {
	sum := sha256.Sum256(canonical)
	return hex.EncodeToString(sum[:])
}

func bindingMarshal(b bindingFile) ([]byte, error) {
	data, err := json.MarshalIndent(b, "", "  ")
	return append(data, '\n'), err
}

// Reads the binding of code, checking every envelope against the chef's key and that the state follows from them.
// It answers nil when there is no binding.
func bindingRead(code initCheckout) (*bindingFile, error) {
	data, err := os.ReadFile(bindingRecordPath(code.Common))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var b bindingFile
	if err := json.Unmarshal(data, &b); err != nil {
		return nil, fmt.Errorf("the binding record is unreadable: %w", err)
	}
	want, err := bindingReplay(code, b.Signed)
	if err != nil {
		return nil, err
	}
	// Which old source the live step retired is jstack's finding, not part of a request: a live binding has one, and a
	// binding revoked after going live keeps it.
	if (want.State == bindingLive && b.Retired == nil) || (b.Retired != nil && want.State != bindingLive && want.State != bindingRevoked) {
		return nil, errors.New("the binding record's retired source does not match its state")
	}
	want.Retired = b.Retired
	have, _ := bindingMarshal(b)
	derived, _ := bindingMarshal(*want)
	if string(have) != string(derived) {
		return nil, errors.New("the binding record does not follow from the chef's signed envelopes")
	}
	return want, nil
}

// Works the binding out again from its signed envelopes alone.
func bindingReplay(code initCheckout, signed []json.RawMessage) (*bindingFile, error) {
	if len(signed) == 0 {
		return nil, errors.New("the binding record holds no signed binding")
	}
	var b *bindingFile
	for i, raw := range signed {
		var wire chefSignedWire
		if err := json.Unmarshal(raw, &wire); err != nil {
			return nil, fmt.Errorf("binding envelope %d is unreadable", i)
		}
		e, err := chefSigned(code, raw, wire.Envelope.Verb, time.Unix(wire.Envelope.Time, 0))
		if err != nil {
			return nil, fmt.Errorf("binding envelope %d: %w", i, err)
		}
		if b, err = bindingApply(b, e, raw); err != nil {
			return nil, fmt.Errorf("binding envelope %d: %w", i, err)
		}
	}
	return b, nil
}

// One signed envelope's change to the binding, as a pure step. It refuses an envelope the state does not allow.
func bindingApply(b *bindingFile, e chefEnvelopeSigned, raw json.RawMessage) (*bindingFile, error) {
	if b == nil && e.Verb != "binding sign" {
		return nil, refuse("no-binding", "This checkout has no binding", "Sign one first with jstack binding sign.")
	}
	var next bindingFile
	if b != nil {
		next = *b
		next.Signed = slices.Clone(b.Signed)
	}
	switch e.Verb {
	case "binding sign":
		if b != nil && b.State != bindingRevoked {
			return nil, refuse("bound", "This checkout already has a "+b.State+" binding", "Revoke it with jstack binding revoke before signing another.")
		}
		var req bindingRequest
		if err := strictDecode(e.Request, &req); err != nil {
			return nil, refuse("bad-request", "The binding request must hold exactly the binding's fields: "+err.Error(), "Run jstack binding sign with every option it names.")
		}
		next = bindingFile{State: bindingPending, Binding: req, Digest: bindingDigest(e.Request), Generation: 1}
	case "binding scope":
		var req bindingScopeRequest
		if err := strictDecode(e.Request, &req); err != nil || req.Binding != b.Digest {
			return nil, refuse("bad-request", "The scope request must name this binding's digest, its paths, actions and check revision", "Run jstack binding scope in this kitchen's main checkout.")
		}
		if b.State == bindingRevoked {
			return nil, refuse("revoked", "This binding is revoked", "Sign a new binding with jstack binding sign.")
		}
		next.Managed, next.Generation = &req, b.Generation+1
	case "binding revoke":
		var req bindingRevokeRequest
		if err := strictDecode(e.Request, &req); err != nil || req.Binding != b.Digest {
			return nil, refuse("bad-request", "The revocation must name this binding's digest", "Run jstack binding revoke in this kitchen's main checkout.")
		}
		if b.State == bindingRevoked {
			return nil, refuse("revoked", "This binding is already revoked", "Nothing to do.")
		}
		next.State = bindingRevoked
	case "plans cutover":
		var req cutoverRequest
		if err := strictDecode(e.Request, &req); err != nil {
			return nil, refuse("bad-request", "The cutover request must hold step and source_revision", "Run jstack plans cutover.")
		}
		switch {
		case req.Step == "fence" && b.State == bindingPending:
			next.State = bindingSwitching
		case req.Step == "live" && b.State == bindingSwitching:
			if b.Binding.Scope != "fixture" {
				return nil, refuse("level", "At jstack level 1 only a fixture binding goes live", "A real kitchen goes live once jstack has level 2.")
			}
			next.State = bindingLive
		default:
			return nil, refuse("cutover-state", "The cutover's "+req.Step+" step does not follow a "+b.State+" binding", "Run the cutover's steps in order: copy, fence, live.")
		}
	default:
		return nil, refuse("bad-request", e.Verb+" does not change a binding", "Use a binding or cutover verb.")
	}
	next.Signed = append(next.Signed, raw)
	return &next, nil
}

// Checks a binding request names this code checkout and a valid plans checkout, as kitchen identity sets out, against
// the owner account at account. It reads; it writes nothing.
func bindingCheck(ctx context.Context, code initCheckout, account string, b bindingRequest, scopes ...string) error {
	bad := func(why, fix string) error { return refuse("bad-binding", why, fix) }
	switch {
	case !bindingNamespace.MatchString(b.Namespace):
		return bad("The namespace must be lower-case words joined by hyphens", "Choose a namespace such as my-kitchen.")
	case code.Worktree != code.Root || b.CodeRoot != code.Root:
		return bad("The binding must name this kitchen's main checkout, "+code.Root+", and be signed there", "Run jstack binding sign in the main checkout, not a station.")
	case b.CodeIdentity != codeIdentity(code):
		return bad("The code identity is not this checkout's Git folder", "Sign the binding again in this checkout.")
	case b.Kitchen != kitchenID(code, b.Namespace):
		return bad("The kitchen ID is not this checkout's ID for that namespace", "Sign the binding again in this checkout.")
	case !destinationBranch(b.IntegrationRef) || !destinationBranch(b.PlansBranch):
		return bad("The integration ref and plans branch must each be a full refs/heads/ branch", "Name them as refs/heads/BRANCH.")
	case !slices.Contains(scopes, b.Scope):
		return bad("The scope must be one of "+strings.Join(scopes, ", "), "At jstack level 1 a binding is planning-only or a fixture; jstack binding scope adds a managed scope.")
	}
	if err := bindingCheckPlans(ctx, code, b); err != nil {
		return err
	}
	rows, err := destinationsRead(account)
	if err != nil {
		return err
	}
	if !destinationsName(rows, "code", b.CodeRoot, b.IntegrationRef, b.CodeIdentity) || !destinationsName(rows, "plans", b.PlansRoot, b.PlansBranch, b.PlansIdentity) {
		return refuse("no-destinations", "The protected destinations do not name the code checkout with its integration ref and the plans checkout with its plans branch",
			"Run jstack destinations set naming both, then sign the binding.")
	}
	// No other binding may name the same plans repository and namespace, or bind that repository under another key.
	owner, err := os.ReadFile(filepath.Join(code.Common, "jstack", "owner.pub"))
	if err != nil {
		return err
	}
	for _, row := range rows {
		if row.Kind != "code" || row.Root == code.Root {
			continue
		}
		other, err := initIdentity(row.Root)
		if err != nil {
			continue
		}
		data, err := os.ReadFile(bindingRecordPath(other.Common))
		if err != nil {
			continue
		}
		var theirs bindingFile
		if json.Unmarshal(data, &theirs) != nil || theirs.State == bindingRevoked || theirs.Binding.PlansIdentity != b.PlansIdentity {
			continue
		}
		key, _ := os.ReadFile(filepath.Join(other.Common, "jstack", "owner.pub"))
		if theirs.Binding.Namespace == b.Namespace || string(key) != string(owner) {
			return refuse("plans-bound", row.Root+" already binds that plans repository, with the same namespace or under another chef key",
				"Choose another namespace, or another plans repository.")
		}
	}
	return nil
}

// Checks the plans checkout a binding names: outside the code checkout, its own main checkout with its signed identity,
// the plans branch checked out, and the same chef key as the code checkout.
func bindingCheckPlans(ctx context.Context, code initCheckout, b bindingRequest) error {
	bad := func(why string) error {
		return refuse("bad-plans", why, "Point the binding at a standalone plans checkout of its own, outside the code checkout, with the plans branch checked out and the chef's owner.pub.")
	}
	root := b.PlansRoot
	if !filepath.IsAbs(root) || filepath.Clean(root) != root {
		return bad("The plans root must be an absolute, clean path")
	}
	if inside(root, code.Root) || inside(code.Root, root) {
		return bad("The plans root must be outside the code checkout")
	}
	plans, err := initIdentity(root)
	if err != nil || plans.Root != root || plans.Worktree != root {
		return bad("The plans root must be the main checkout of its own Git repository")
	}
	if codeIdentity(plans) != b.PlansIdentity {
		return bad("The plans checkout's Git folder is not the one the binding names")
	}
	if head, err := initLandingRefRead(ctx, plans, "symbolic-ref", "-q", "HEAD"); err != nil || head != b.PlansBranch+"\n" {
		return bad("The plans checkout does not have " + b.PlansBranch + " checked out")
	}
	ours, err1 := os.ReadFile(filepath.Join(code.Common, "jstack", "owner.pub"))
	theirs, err2 := os.ReadFile(filepath.Join(plans.Common, "jstack", "owner.pub"))
	if err1 != nil || err2 != nil || strings.TrimSpace(string(ours)) != strings.TrimSpace(string(theirs)) {
		return bad("The plans checkout's .git/jstack/owner.pub must hold the same chef key as the code checkout's")
	}
	return nil
}

// Whether path is dir or inside it.
func inside(path, dir string) bool {
	return path == dir || strings.HasPrefix(path, dir+string(filepath.Separator))
}

// The kitchen of code, resolved as every route resolves it before it reads or writes: a binding whose every envelope
// verifies, naming this main checkout, with its plans checkout and destinations still as signed. It refuses a
// checkout with no binding, and a revoked one.
func kitchenResolve(ctx context.Context, code initCheckout, account string) (*bindingFile, error) {
	b, err := bindingRead(code)
	if err != nil {
		return nil, refuse("bad-binding", err.Error(), "Sign the binding again with jstack binding sign.")
	}
	if b == nil {
		return nil, refuse("not-a-kitchen", code.Root+" has no binding", "Sign one with jstack binding sign in the kitchen's main checkout.")
	}
	if b.State == bindingRevoked {
		return nil, refuse("revoked", "This kitchen's binding is revoked, so only the chef's reads run", "Sign a new binding with jstack binding sign.")
	}
	if err := bindingCheck(ctx, code, account, b.Binding, b.Binding.Scope); err != nil {
		return nil, err
	}
	return b, nil
}
