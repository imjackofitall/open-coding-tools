package main

// jstack init --image and --remove in a bound kitchen: each the chef's signed operation (specifications/jstack/
// api-contract.md, "Where each route commits"). An unbound kitchen keeps today's jstack init (init_trust.go).
//
// --image commits at the exclusive create of the installation marker holding the installation ID the request names.
// The owner-signed launch approval is staged in the grants folder before it, so after the commit point recovery
// publishes it into grants/ with no new signature. --remove commits at the rename of the marker to the removal marker;
// after it the adoption journal is restored, the removal marker removed, then the approval.

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// The request of jstack init --image: installation is a fresh ID the CLI picks.
type initImageRequest struct {
	Image        string `json:"image"`
	CookAgent    string `json:"cook_agent"`
	CookModel    string `json:"cook_model"`
	Installation string `json:"installation"`
}

type initRemoveRequest struct {
	Installation string `json:"installation"`
}

// Where an approval waits for its commit point. The name is not an installation record's, so no reader of grants/
// takes it for one.
func initStagedGrant(grants, installation string) string {
	return filepath.Join(grants, ".staged-"+installation+".json")
}

// jstack init in a bound kitchen, from runInitCLI.
func chefInitCLI(host initHost, c initCheckout, owner uint32, a chefCLIArgs, cookRuntime string) int {
	image := a.verb == "init image"
	// The envelope's verb names the form; the CLI's names the command, as every other jstack init answer does.
	answer := func(env envelope) int {
		env.Verb = "init"
		return chefCLIPrint(env, a.asJSON)
	}
	if a.operation == "" || (a.owner == "") == (a.signed == "") {
		fix := "jstack init --remove --operation ID --owner ACCOUNT"
		if image {
			fix = "jstack init --image IMAGE --cook-agent AGENT --model MODEL --owner ACCOUNT --operation ID"
		}
		return answer(chefCLIFailed(a.verb, refuse("unsigned",
			"In a bound kitchen jstack init --image and --remove are the chef's signed operations, so they need --operation and a signature; nothing changed", fix)))
	}
	if cookRuntime != "" {
		return answer(chefCLIFailed(a.verb, refuse("bad-request", "A bound kitchen's signed approval names no cook runtime at jstack level 1",
			"Run it again without --cook-runtime.")))
	}
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Minute)
	defer stop()
	place := chefPlace{ctx, c, filepath.Dir(host.Grants), host}
	sign := chefCLIKeychain(host, c, a.owner)
	if !image {
		return answer(chefInitRemoveExec(place, host.Grants, a, chefNow(), sign, os.Stdin, os.Stderr))
	}
	if err := host.local(host.OMP, false); err != nil {
		return answer(chefCLIFailed(a.verb, refuse("no-omp", "install the local omp gateway: "+err.Error(), "Install omp under ~/"+initLocalHome+"/bin.")))
	}
	program, err := initProgramID(host.Executable)
	if err != nil {
		return answer(chefCLIFailed(a.verb, err))
	}
	return answer(chefInitImageExec(place, host.Grants, owner, program, a, chefNow(), sign, os.Stderr))
}

// The installation a run of operation already recorded, so a retry is the same request; "" when there is none.
func chefInitRecorded(place chefPlace, kitchen, verb, operation string) string {
	rec, err := opRead(opKitchenDir(place.code), operationKey(kitchen, "chef", operation))
	if err != nil || rec == nil || rec.Route != verb {
		return ""
	}
	var req struct {
		Installation string `json:"installation"`
	}
	json.Unmarshal(rec.Request, &req)
	return req.Installation
}

// Signs the launch approval and the envelope with one key read, then runs it under the checkout lock that Prep and
// launch share with approval.
func chefInitImageExec(place chefPlace, grants string, owner uint32, program string, a chefCLIArgs, now time.Time, sign chefSignAll, stderr io.Writer) envelope {
	code := place.code
	if code.Worktree != code.Root {
		return chefCLIFailed(a.verb, refuse("station", "jstack init writes from the kitchen's main checkout, not a station", "cd "+shellQuote(code.Root)+" and run it again."))
	}
	b, err := place.currentBinding()
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	id := chefInitRecorded(place, b.Binding.Kitchen, a.verb, a.operation)
	fresh := id == ""
	if fresh {
		if id, err = initNewInstallation(); err != nil {
			return chefCLIFailed(a.verb, err)
		}
	}
	g := initGrant{code.Root, code.Common, code.Device, code.Inode, owner, id, a.get("image"), program, a.get("cook-agent"), a.get("model"), ""}
	body, err := json.Marshal(initImageRequest{g.Image, g.CookAgent, g.Model, id})
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	fmt.Fprintf(stderr, "Approve local jstack for %s\nImage: %s\nCook profile: %s\nModel: %s\nCook runtime: omp\n", code.Root, g.Image, g.CookAgent, g.Model)
	wire, signatures, err := chefCLISign(chefEnvelopeSigned{a.operation, b.Binding.Kitchen, a.verb, body, now.Unix()}, sign, stderr, initGrantPayload(g))
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	grant, err := json.Marshal(initSignedGrant{g, signatures[0]})
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	lock, err := initCheckoutLock(code, syscall.LOCK_EX)
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	defer lock.Close()
	// A new operation's approval is staged before the operation is recorded, so a recovery that finds the operation
	// stranded before its commit point, run by any later chef call, has the owner's signature the record does not hold.
	// A staged approval is no installation record, and one whose operation is refused is removed.
	staged := initStagedGrant(grants, id)
	if fresh {
		if err := chefWriteFile(staged, append(grant, '\n')); err != nil {
			return chefCLIFailed(a.verb, err)
		}
	}
	env := chefCLIAnswer(code, a, place.initImage(b, grants, append(grant, '\n')), wire, now)
	if reply, ok := env.Data.(opReply); fresh && ok && reply.Status == "refused" {
		os.Remove(staged)
	}
	return env
}

func chefInitRemoveExec(place chefPlace, grants string, a chefCLIArgs, now time.Time, sign chefSignAll, stdin io.Reader, stderr io.Writer) envelope {
	b, err := place.currentBinding()
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	var wire []byte
	if a.signed != "" {
		if wire, err = chefCLIReadSigned(a.signed, stdin); err != nil {
			return chefCLIFailed(a.verb, err)
		}
	}
	lock, err := initCheckoutLock(place.code, syscall.LOCK_EX)
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	defer lock.Close()
	return chefCLIRunRoute(place, a, place.initRemove(b, grants), wire, func() (any, error) {
		id := chefInitRecorded(place, b.Binding.Kitchen, a.verb, a.operation)
		if id != "" {
			return initRemoveRequest{id}, nil
		}
		repo, err := initBoundGit(place.code)
		if err != nil {
			return nil, err
		}
		defer repo.Close()
		if id, err = initReadMarker(repo); err != nil {
			return nil, refuse("not-installed", "This checkout has no launch approval to remove", "Nothing to do.")
		}
		return initRemoveRequest{id}, nil
	}, now, sign, stderr)
}

// jstack init --image: stage the approval, create the marker (the commit point), publish the approval, drop the staged
// copy. grant is the owner-signed approval the CLI signed with the envelope.
func (c chefPlace) initImage(b *bindingFile, grants string, grant []byte) chefRoute {
	r := c.kitchenRoute("init image", b.Binding.Kitchen)
	record := initRecord(c.code, grants)
	marker := filepath.Join(c.code.Common, initMarker)
	r.Result = func(rec opRecord) any {
		var req initImageRequest
		json.Unmarshal(rec.Request, &req)
		return map[string]string{"installation": req.Installation, "approval": record}
	}
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		var req initImageRequest
		if strictDecode(e.Request, &req) != nil || !initInstallationID.MatchString(req.Installation) {
			return chefPrepared{}, refuse("bad-request", "The request must hold exactly image, cook_agent, cook_model and a 64-hex installation",
				"Run jstack init --image with --operation in the kitchen's main checkout.")
		}
		staged := initStagedGrant(grants, req.Installation)
		data := grant
		if committed {
			// Past the commit point the approval is the one staged before it, or already published: no new signature.
			var err error
			if data, err = os.ReadFile(staged); errors.Is(err, os.ErrNotExist) {
				data, err = os.ReadFile(record)
			}
			if err != nil {
				return chefPrepared{}, err
			}
		} else if err := c.initImageCheck(req, grant, record); err != nil {
			return chefPrepared{}, err
		}
		markerAfter := contentDigest([]byte(req.Installation + "\n"))
		markerState := func() (string, error) { return fileDigest(marker) }
		stage := chefFileEffect(staged, data)
		stagedState, stagedAfter := stage.State, stage.After
		// Once the marker holds this installation the staging has done its work, though the staged copy is gone.
		stage.State = func() (string, error) {
			if got, err := markerState(); err != nil || got == markerAfter {
				return stagedAfter, err
			}
			return stagedState()
		}
		publishAfter := contentDigest(data)
		return chefPrepared{Effects: []chefEffect{
			stage,
			{Target: marker, After: markerAfter, State: markerState, Do: func() error { return initCreateMarker(c.code, req.Installation) },
				Evidence: eventEvidence{Kind: "file", Target: marker, After: markerAfter}},
			{Target: record, After: publishAfter, State: func() (string, error) { return fileDigest(record) }, Do: func() error { return initPublishGrant(staged, record, publishAfter) },
				Evidence: eventEvidence{Kind: "file", Target: record, After: publishAfter}},
			chefFileEffect(staged, nil),
		}, Commit: 1}, nil
	}
	return r
}

// Everything jstack init --image checks before its commit point: the kitchen, the request, the owner's signature over
// the approval, and that the checkout has no approval, marker or unfinished removal.
func (c chefPlace) initImageCheck(req initImageRequest, grant []byte, record string) error {
	if _, err := kitchenResolve(c.ctx, c.code, c.account); err != nil {
		return err
	}
	bad := func(why string) error {
		return refuse("bad-request", why, "Run jstack init --image with a local sha256 image ID, a Nodeterm cook profile and an exact provider/model.")
	}
	if !initImageID.MatchString(req.Image) || !initAgentID.MatchString(req.CookAgent) || !initModelID.MatchString(req.CookModel) {
		return bad("The image must be a local sha256 image ID, the cook a Nodeterm profile ID and the model an exact provider/model")
	}
	var signed initSignedGrant
	if grant == nil || json.Unmarshal(grant, &signed) != nil {
		return refuse("unsigned", "The launch approval carries no owner signature", "Run jstack init --image with --owner ACCOUNT, which signs it with the envelope.")
	}
	g := signed.Grant
	if g.Root != c.code.Root || g.Common != c.code.Common || g.Device != c.code.Device || g.Inode != c.code.Inode || g.Installation != req.Installation ||
		g.Image != req.Image || g.CookAgent != req.CookAgent || g.Model != req.CookModel || g.CookRuntime != "" {
		return bad("The launch approval does not name this checkout and this request")
	}
	repo, err := initBoundGit(c.code)
	if err != nil {
		return err
	}
	defer repo.Close()
	key, err := initReadOwnerKey(repo)
	if err != nil || !ed25519.Verify(key, initGrantPayload(g), signed.Signature) {
		return refuse("bad-signature", "The launch approval is not signed by this kitchen's chef key", "Sign it with the Keychain account that holds this checkout's owner key.")
	}
	if id, err := initReadMarker(repo); err == nil {
		return refuse("installed", "This checkout's installation marker holds installation "+id+", not "+req.Installation,
			"Remove that approval first with jstack init --remove --operation ID --owner ACCOUNT.")
	} else if _, err := repo.Lstat(initMarker); !errors.Is(err, os.ErrNotExist) {
		return refuse("installed", "This checkout has an installation marker jstack cannot read", "Move .git/"+initMarker+" aside, then approve under a new operation ID.")
	}
	if _, err := repo.Lstat(initRemovalMarker); !errors.Is(err, os.ErrNotExist) {
		return refuse("removing", "A jstack init --remove has not finished", "Finish it by repeating its jstack init --remove command, then approve under a new operation ID.")
	}
	if _, err := os.Lstat(record); !errors.Is(err, os.ErrNotExist) {
		return refuse("approved", "The owner account already holds a launch approval for this checkout", "Remove it first with jstack init --remove --operation ID --owner ACCOUNT.")
	}
	return nil
}

// The commit point of jstack init --image: the marker appears holding the whole id or not at all. The id is written
// to a temporary file and synced first, then linked into place, which fails if any marker is there, and the folder
// is synced.
func initCreateMarker(c initCheckout, id string) error {
	repo, err := initBoundGit(c)
	if err != nil {
		return err
	}
	repo.Close()
	// A temporary file left by a stop before its link is stale: every marker write holds the event log lock.
	stale, _ := filepath.Glob(filepath.Join(c.Common, "."+initMarker+"-*"))
	for _, file := range stale {
		os.Remove(file)
	}
	tmp, err := os.CreateTemp(c.Common, "."+initMarker+"-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, writeErr := fmt.Fprintln(tmp, id)
	if err := errors.Join(writeErr, tmp.Chmod(0644), fullSync(tmp), tmp.Close()); err != nil {
		return err
	}
	crashPoint("init-marker")
	if err := os.Link(tmp.Name(), filepath.Join(c.Common, initMarker)); errors.Is(err, os.ErrExist) {
		return errors.New("another approval's installation marker appeared meanwhile")
	} else if err != nil {
		return err
	}
	return syncDir(c.Common)
}

// Publishes the staged approval once, without overwriting another one, as today's jstack init does.
func initPublishGrant(staged, record, after string) error {
	if err := os.Link(staged, record); errors.Is(err, os.ErrExist) {
		if got, err := fileDigest(record); err != nil || got != after {
			return errors.New("another launch approval for this checkout was published meanwhile")
		}
	} else if err != nil {
		return err
	}
	return syncDir(filepath.Dir(record))
}

// jstack init --remove: rename the marker (the commit point), restore what the adoption journal names and remove the
// removal marker, then remove the approval.
func (c chefPlace) initRemove(b *bindingFile, grants string) chefRoute {
	r := c.kitchenRoute("init remove", b.Binding.Kitchen)
	record := initRecord(c.code, grants)
	r.Result = func(rec opRecord) any {
		var req initRemoveRequest
		json.Unmarshal(rec.Request, &req)
		// A path edited after adoption is someone else's: the removal leaves it and names it.
		var left []string
		data, _ := os.ReadFile(filepath.Join(c.code.Common, "jstack", "removal-left-"+req.Installation+".json"))
		json.Unmarshal(data, &left)
		return map[string]any{"installation": req.Installation, "removed": record, "left": left}
	}
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		var req initRemoveRequest
		if strictDecode(e.Request, &req) != nil || !initInstallationID.MatchString(req.Installation) {
			return chefPrepared{}, refuse("bad-request", "The request must hold exactly a 64-hex installation", "Run jstack init --remove with --operation in the kitchen's main checkout.")
		}
		if !committed {
			if err := c.initRemoveCheck(req, record); err != nil {
				return chefPrepared{}, err
			}
		}
		withRepo := func(do func(*os.Root) error) error {
			repo, err := initBoundGit(c.code)
			if err != nil {
				return err
			}
			defer repo.Close()
			return do(repo)
		}
		holds := func(name string) (held bool, err error) {
			err = withRepo(func(repo *os.Root) error {
				id, err := initReadMarkerAt(repo, name)
				held = err == nil && id == req.Installation
				return nil
			})
			return held, err
		}
		// Once the marker no longer holds this installation, the rename has passed, whatever the steps after it did.
		renamed := func() (string, error) {
			held, err := holds(initMarker)
			if held {
				return "installed", err
			}
			return "renamed", err
		}
		restored := func() (string, error) {
			held, err := holds(initRemovalMarker)
			if held {
				return "pending", err
			}
			return "restored", err
		}
		marker := filepath.Join(c.code.Common, initMarker)
		removal := filepath.Join(c.code.Common, initRemovalMarker)
		return chefPrepared{Effects: []chefEffect{
			{Target: marker, After: "renamed", State: renamed, Evidence: eventEvidence{Kind: "marker", Target: marker, After: "renamed"},
				Do: func() error {
					return withRepo(func(repo *os.Root) error {
						if err := repo.Rename(initMarker, initRemovalMarker); err != nil {
							return err
						}
						return syncDir(c.code.Common)
					})
				}},
			{Target: removal, After: "restored", State: restored, Evidence: eventEvidence{Kind: "journal", Target: removal, After: "restored"},
				Do: func() error {
					return withRepo(func(repo *os.Root) error {
						_, err := initRemovalRestore(c.code, repo, req.Installation, true)
						return err
					})
				}},
			chefFileEffect(record, nil),
		}, Commit: 0}, nil
	}
	return r
}

// Everything jstack init --remove checks before its commit point. The kitchen switch and live allocations arrive at
// jstack level 2: at level 1 a bound kitchen is never on and has no allocation, so neither is checked here.
func (c chefPlace) initRemoveCheck(req initRemoveRequest, record string) error {
	if _, err := kitchenResolve(c.ctx, c.code, c.account); err != nil {
		return err
	}
	repo, err := initBoundGit(c.code)
	if err != nil {
		return err
	}
	defer repo.Close()
	if id, err := initReadMarker(repo); err != nil || id != req.Installation {
		return refuse("not-installed", "This checkout's installation marker does not hold installation "+req.Installation,
			"Run jstack init --status, then remove the approval it names under a new operation ID.")
	}
	if _, err := repo.Lstat(initRemovalMarker); !errors.Is(err, os.ErrNotExist) {
		return refuse("removing", "An earlier jstack init --remove has not finished", "Finish it by repeating its jstack init --remove command.")
	}
	signed, err := initReadGrantFile(filepath.Dir(record), filepath.Base(record))
	g := signed.Grant
	if err != nil || g.Root != c.code.Root || g.Common != c.code.Common || g.Device != c.code.Device || g.Inode != c.code.Inode || g.Installation != req.Installation {
		return refuse("no-approval", "The owner account holds no launch approval for installation "+req.Installation+" of this checkout",
			"Run jstack init --status to see this checkout's approval.")
	}
	j, err := initOpenAdoption(c.code, req.Installation)
	if err != nil {
		return refuse("bad-adoption", "The adoption journal cannot be read: "+err.Error(), "Repair or move aside .git/"+initAdoptionFile+", then remove under a new operation ID.")
	}
	defer j.close()
	if err := initCheckPrepUndone(j.checkout, req.Installation); err != nil {
		return refuse("prep-not-undone", err.Error(), "Undo that Prep run, then remove under a new operation ID.")
	}
	return nil
}
