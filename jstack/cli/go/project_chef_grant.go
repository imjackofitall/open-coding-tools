package main

// The chef's own level-1 commands for Chiperus, each signed with the chef's key from the Keychain:
//
//	jstack actor grant --public-key HEX --owner ACCOUNT   issues this kitchen's Chiperus the public key it named, at
//	                                                      the next generation, which retires every older key
//	jstack actor revoke --owner ACCOUNT                   raises the generation with no key
//	jstack plans adopt COMMIT --owner ACCOUNT             records a commit someone else put on the plans branch as
//	                                                      the writer's tip, after checking the kitchen's records at
//	                                                      it whole
//
// Each runs in the kitchen's main checkout, from the installed launcher. jstack never holds Chiperus's private key:
// Chipolata makes it and keeps it in the Keychain, and names only its public half.

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type chefActorGrant struct {
	Role         string `json:"role"`
	Installation string `json:"installation"`
	Kitchen      string `json:"kitchen"`
	Generation   uint64 `json:"generation"`
	PublicKey    string `json:"publicKey"`
}

type chefSignedActorGrant struct {
	Grant     chefActorGrant `json:"grant"`
	Signature []byte         `json:"signature"`
}

func chefActorGrantPayload(grant chefActorGrant) []byte {
	body, _ := json.Marshal(grant)
	return append([]byte("jstack-actor-grant-v1\x00"), body...)
}

func chefActorGrants(host initHost) string { return filepath.Join(host.Grants, "actors") }

func chefReadActorGrant(host initHost, installation string) (chefSignedActorGrant, error) {
	var signed chefSignedActorGrant
	if !initInstallationID.MatchString(installation) {
		return signed, errors.New("invalid installation")
	}
	dir := chefActorGrants(host)
	if err := host.local(dir, true); err != nil {
		return signed, err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return signed, err
	}
	defer root.Close()
	data, err := initReadSmall(root, installation+".json")
	if err == nil {
		err = chefDecode(data, &signed)
	}
	return signed, err
}

type chefOwnerSign func(ed25519.PublicKey, []byte) ([]byte, error)

// Issues the kitchen at root's Chiperus a key at the next generation, or revokes it with no key when public is empty.
// The grant is written under the kitchen's event log lock, which every Chiperus write and fence holds from its
// authority check to its effect, so a grant change and a write are ordered one way or the other.
func chefSetActor(ctx context.Context, host initHost, root, public string, sign chefOwnerSign) (chefActorGrant, error) {
	var grant chefActorGrant
	if public != "" {
		if key, err := hex.DecodeString(public); err != nil || len(key) != ed25519.PublicKeySize || public != strings.ToLower(public) {
			return grant, chefRefusal{"bad-key", "The public key is not 64 lower-case hex digits", "Copy the public key Chiperus names when it refuses to start."}
		}
	}
	code, routes, err := chefInstallation(host, root)
	if err != nil {
		return grant, err
	}
	installed, owner, err := chefOwner(host, code)
	if err != nil {
		return grant, err
	}
	events, err := eventLockOpen(code)
	if err != nil {
		return grant, err
	}
	defer events.Close()
	generation, kitchen := uint64(1), ""
	previous, err := chefReadActorGrant(host, installed.Grant.Installation)
	switch {
	case err == nil:
		generation, kitchen = previous.Grant.Generation+1, previous.Grant.Kitchen
	case !errors.Is(err, os.ErrNotExist):
		return grant, err
	case public == "":
		return grant, chefRefusal{"no-actor-grant", "This kitchen has no actor grant to revoke", "Nothing to do."}
	}
	if public != "" {
		var report struct {
			Kitchen  *string
			Problems []chefRefusal
		}
		if err := chefAdapter(ctx, host, "chef-kitchen", &report, routes); err != nil {
			return grant, err
		}
		if report.Kitchen == nil {
			for _, problem := range report.Problems {
				if problem.Code == "no-grant" {
					return grant, problem
				}
			}
			return grant, errors.New("the kitchen's binding names no kitchen")
		}
		kitchen = *report.Kitchen
	}
	grant = chefActorGrant{"chiperus", installed.Grant.Installation, kitchen, generation, public}
	signature, err := sign(owner, chefActorGrantPayload(grant))
	if err != nil {
		return grant, err
	}
	if !ed25519.Verify(owner, chefActorGrantPayload(grant), signature) {
		return grant, errors.New("the grant is not signed by this kitchen's chef key")
	}
	return grant, durableWrite(chefActorGrants(host), grant.Installation+".json", chefSignedActorGrant{grant, signature}, false)
}

// Adopts the plans branch's tip as the writer's own, after the kitchen's records at it pass every whole-record check.
func chefAdopt(ctx context.Context, host initHost, root, commit string, sign chefOwnerSign) error {
	if !initCommitID.MatchString(commit) {
		return chefRefusal{"bad-commit", commit + " is not a full commit ID", "Name the plans branch's tip by its full commit ID."}
	}
	code, routes, err := chefInstallation(host, root)
	if err != nil {
		return err
	}
	_, owner, err := chefOwner(host, code)
	if err != nil {
		return err
	}
	var report struct{ Kitchen *string }
	if err := chefAdapter(ctx, host, "chef-kitchen", &report, routes); err != nil {
		return err
	}
	if report.Kitchen == nil {
		return chefRefusal{"no-grant", "The kitchen's binding does not verify", "Ask the chef to sign this checkout's binding again."}
	}
	dest, err := chefAdmit(ctx, host, code, routes, *report.Kitchen)
	if err != nil {
		return err
	}
	plans, err := initCheckoutLock(dest.Plans, syscall.LOCK_EX)
	if err != nil {
		return err
	}
	defer plans.Close()
	journal, err := initOpenProjectPublishJournal(ctx, host, dest.Plans, dest.Ref)
	if err != nil {
		return err
	}
	defer journal.Close()
	tip, err := chefTip(ctx, dest)
	if err != nil {
		return err
	}
	if tip != commit {
		return chefRefusal{"not-the-tip", commit + " is not the plans branch's tip, " + tip, "Adopt the tip, or move the plans branch first."}
	}
	if err := chefCheckNamespace(ctx, host, dest, tip); err != nil {
		return err
	}
	adoption, _ := json.Marshal(map[string]string{"plans": dest.Plans.Root, "ref": dest.Ref, "commit": tip, "time": time.Now().UTC().Format(time.RFC3339)})
	payload := append([]byte("jstack-plans-adopt-v1\x00"), adoption...)
	signature, err := sign(owner, payload)
	if err != nil {
		return err
	}
	if !ed25519.Verify(owner, payload, signature) {
		return errors.New("the adoption is not signed by this kitchen's chef key")
	}
	record := map[string]any{"adoption": json.RawMessage(adoption), "signature": signature}
	if err := durableWrite(filepath.Join(host.Grants, "plans-adoptions"), tip+".json", record, false); err != nil {
		return err
	}
	return initRecordWriterTip(journal, dest.Ref, tip)
}

// Checks every card record in the namespace at tip whole, by the namespace's layout: either the namespace is one area,
// with README.md and cards/ directly in it, or each folder with a README.md or cards/ that is not a reserved one or
// the trail is an area. A namespace that mixes the two is refused.
func chefCheckNamespace(ctx context.Context, host initHost, dest chefDestination, tip string) error {
	listed, err := initLandingRefRead(ctx, dest.Plans, "ls-tree", "-r", "--name-only", tip, "--", dest.Namespace+"/")
	if err != nil {
		return err
	}
	pilot, areas := false, map[string]bool{}
	for name := range strings.SplitSeq(strings.TrimSpace(listed), "\n") {
		rel, ok := strings.CutPrefix(name, dest.Namespace+"/")
		first, rest, nested := strings.Cut(rel, "/")
		switch {
		case !ok || strings.HasPrefix(name, dest.Trail+"/"):
		case rel == "README.md" || (nested && first == "cards"):
			pilot = true
		case nested && !chefReserved[first] && (rest == "README.md" || strings.HasPrefix(rest, "cards/")):
			areas[first] = true
		}
	}
	broken := func(why string) error {
		return chefRefusal{"records-broken", "The kitchen's records at " + tip + " do not pass: " + why, "Fix the records with a commit, then adopt that commit."}
	}
	switch {
	case pilot && len(areas) > 0:
		return broken("the namespace holds cards both directly and in areas")
	case pilot:
		areas = nil
	case len(areas) == 0:
		return nil
	}
	if _, err := checkProjectRecords(ctx, dest.Plans, dest.Namespace+"/", tip, areas, projectPublisher{host: host}.readYAML(ctx)); err != nil {
		return broken(err.Error())
	}
	return nil
}

// jstack actor grant --public-key HEX --owner ACCOUNT, jstack actor revoke --owner ACCOUNT, and jstack plans adopt
// COMMIT --owner ACCOUNT.
func runChefCLI(args []string) int {
	grant := len(args) == 6 && args[0] == "actor" && args[1] == "grant" && args[2] == "--public-key" && args[4] == "--owner"
	revoke := len(args) == 4 && args[0] == "actor" && args[1] == "revoke" && args[2] == "--owner"
	adopt := len(args) == 5 && args[0] == "plans" && args[1] == "adopt" && args[3] == "--owner"
	if (!grant && !revoke && !adopt) || !initKeychainAccount.MatchString(args[len(args)-1]) {
		fmt.Fprintln(os.Stderr, "usage: jstack actor grant --public-key HEX --owner ACCOUNT | jstack actor revoke --owner ACCOUNT | jstack plans adopt COMMIT --owner ACCOUNT")
		return 2
	}
	refuse := func(err error) int {
		var refused chefRefusal
		if errors.As(err, &refused) {
			fmt.Fprintf(os.Stderr, "jstack %s %s: %s\nNext: %s\n", args[0], args[1], refused.Reason, refused.Next)
		} else {
			fmt.Fprintf(os.Stderr, "jstack %s %s: %v\n", args[0], args[1], err)
		}
		return 3
	}
	host, err := initInstalled()
	if err != nil {
		return refuse(err)
	}
	cwd, err := os.Getwd()
	if err == nil {
		cwd, err = filepath.EvalSymlinks(cwd)
	}
	if err != nil {
		return refuse(err)
	}
	account := args[len(args)-1]
	sign := func(public ed25519.PublicKey, data []byte) ([]byte, error) {
		return host.ownerSign(account, public, data)
	}
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Minute)
	defer stop()
	if adopt {
		if err := chefAdopt(ctx, host, cwd, args[2], sign); err != nil {
			return refuse(err)
		}
		fmt.Printf("Adopted %s as the plans writer's tip.\n", args[2])
		return 0
	}
	public := ""
	if grant {
		public = args[3]
	}
	granted, err := chefSetActor(ctx, host, cwd, public, sign)
	if err != nil {
		return refuse(err)
	}
	if grant {
		fmt.Printf("Granted Chiperus for kitchen %s, generation %d. Start Chiperus again to use it.\n", granted.Kitchen, granted.Generation)
	} else {
		fmt.Printf("Revoked Chiperus for kitchen %s: generation %d has no key.\n", granted.Kitchen, granted.Generation)
	}
	return 0
}
