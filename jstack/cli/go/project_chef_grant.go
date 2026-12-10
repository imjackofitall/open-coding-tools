package main

// The chef's own level-1 commands for Chiperus, each signed with the chef's key from the Keychain:
//
//	jstack actor grant --public-key HEX --owner ACCOUNT   issues this kitchen's Chiperus the public key it named, at
//	                                                      the next generation, which retires every older key
//	jstack actor revoke --owner ACCOUNT                   raises the generation with no key
//
// Each runs in the kitchen's main checkout, from the installed launcher. jstack never holds Chiperus's private key:
// Chipolata makes it and keeps it in the Keychain, and names only its public half. The kitchen a grant names is the
// namespace of the checkout's signed binding.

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
	code, err := chefInstallation(host, root)
	if err != nil {
		return grant, err
	}
	installed, owner, err := chefOwner(host, code)
	if err != nil {
		return grant, err
	}
	// A grant change revokes the allocations admitted under the old one, so it is ordered under the cook slots lock
	// against every launch's lease answer, card write and finalise decision.
	unlock, err := cookSlotsLock(code)
	if err != nil {
		return grant, err
	}
	defer unlock()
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
		b, err := kitchenResolve(ctx, code, filepath.Dir(host.Grants))
		if err != nil {
			return grant, err
		}
		kitchen = b.Binding.Namespace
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

// Checks the kitchen's records at tip whole, as adoption needs them: the namespace's one layout, every card record
// by it, and every trail file row by row.
func chefCheckNamespace(ctx context.Context, host initHost, dest chefDestination, tip string) error {
	layout, err := chefNamespaceLayout(ctx, dest, tip)
	if err != nil {
		return err
	}
	if _, err := chefTrailFiles(ctx, dest, tip); err != nil {
		if r, ok := chefAsRefusal(err); ok {
			return chefRecordsBroken(tip, r.Reason)
		}
		return err
	}
	areas := layout.Areas
	switch {
	case layout.Pilot:
		areas = nil
	case len(areas) == 0:
		return nil
	}
	if _, err := checkProjectRecords(ctx, dest.Plans, dest.Namespace+"/", tip, areas, projectPublisher{host: host}.readYAML(ctx)); err != nil {
		return chefRecordsBroken(tip, err.Error())
	}
	return nil
}

// jstack actor grant --public-key HEX --owner ACCOUNT and jstack actor revoke --owner ACCOUNT. jstack plans adopt is
// the chef's signed operation in plans_cli.go.
func runChefCLI(args []string) int {
	grant := len(args) == 6 && args[0] == "actor" && args[1] == "grant" && args[2] == "--public-key" && args[4] == "--owner"
	revoke := len(args) == 4 && args[0] == "actor" && args[1] == "revoke" && args[2] == "--owner"
	if (!grant && !revoke) || !initKeychainAccount.MatchString(args[len(args)-1]) {
		fmt.Fprintln(os.Stderr, "usage: jstack actor grant --public-key HEX --owner ACCOUNT | jstack actor revoke --owner ACCOUNT")
		return 2
	}
	refuse := func(err error) int {
		if refused, ok := chefAsRefusal(err); ok {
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
