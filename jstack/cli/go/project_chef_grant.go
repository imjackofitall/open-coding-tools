package main

// The chef's own level-1 commands for Chiperus, each signed with the chef's key from the Keychain:
//
//	jstack chiperus grant --owner ACCOUNT        grants this kitchen's Chiperus a fresh actor key, at the next
//	                                             generation, which retires the old one
//	jstack plans adopt COMMIT --owner ACCOUNT    records a commit someone else put on the plans branch as the writer's
//	                                             tip, after checking the kitchen's records at it whole
//
// Both run in the kitchen's main checkout, from the installed launcher.

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// The Keychain item that holds a kitchen's Chiperus key, keyed by the kitchen's main checkout root. Chipolata loads
// it at launch: "GENERATION SEEDHEX".
const chefKeychainService = "jstack chiperus actor"

// Only the fixture executable replaces this, to stub the Keychain in tests.
var chefSecurity = "/usr/bin/security"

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

// Writes a file in a private folder of the owner account by temporary file and rename, so a reader sees all or none.
func chefWritePrivate(dir, name string, data []byte) error {
	if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	f, err := root.OpenFile(name+".tmp", os.O_WRONLY|os.O_CREATE|os.O_TRUNC|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err = errors.Join(err, f.Sync(), f.Close()); err != nil {
		return err
	}
	return root.Rename(name+".tmp", name)
}

type chefOwnerSign func(ed25519.PublicKey, []byte) ([]byte, error)

// Grants the kitchen at root's Chiperus a new actor key under the next generation. The key is stored before the
// grant names it, so a stop in between leaves the old grant current and the chef runs the grant again.
func chefGrantActor(ctx context.Context, host initHost, root string, sign chefOwnerSign, store func(root string, generation uint64, seed []byte) error) (chefActorGrant, error) {
	var grant chefActorGrant
	code, routes, err := chefInstallation(host, root)
	if err != nil {
		return grant, err
	}
	installed, owner, err := chefOwner(host, code)
	if err != nil {
		return grant, err
	}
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
	generation := uint64(1)
	if previous, err := chefReadActorGrant(host, installed.Grant.Installation); err == nil {
		generation = previous.Grant.Generation + 1
	} else if !errors.Is(err, os.ErrNotExist) {
		return grant, err
	}
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return grant, err
	}
	defer clear(private)
	grant = chefActorGrant{"chiperus", installed.Grant.Installation, *report.Kitchen, generation, hex.EncodeToString(public)}
	signature, err := sign(owner, chefActorGrantPayload(grant))
	if err != nil {
		return grant, err
	}
	if !ed25519.Verify(owner, chefActorGrantPayload(grant), signature) {
		return grant, errors.New("the grant is not signed by this kitchen's chef key")
	}
	if err := store(code.Root, generation, private.Seed()); err != nil {
		return grant, err
	}
	data, err := json.Marshal(chefSignedActorGrant{grant, signature})
	if err != nil {
		return grant, err
	}
	return grant, chefWritePrivate(chefActorGrants(host), grant.Installation+".json", data)
}

func chefKeychainStore(root string, generation uint64, seed []byte) error {
	secret := fmt.Sprintf("%d %x", generation, seed)
	defer clear([]byte(secret))
	cmd := exec.Command(chefSecurity, "add-generic-password", "-U", "-s", chefKeychainService, "-a", root, "-w", secret)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C"}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("the Keychain did not store the Chiperus key: %v %s", err, out)
	}
	return nil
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
	// Every card the namespace holds is checked whole, in either layout: cards/ directly in the namespace, or in areas.
	listed, err := initLandingRefRead(ctx, dest.Plans, "ls-tree", "-r", "--name-only", tip, "--", dest.Namespace)
	if err != nil {
		return err
	}
	if strings.Contains(listed, "/cards/") {
		pilot := strings.Contains(listed, dest.Namespace+"/cards/")
		if _, err := checkProjectRecords(ctx, dest.Plans, dest.Namespace+"/", tip, !pilot, projectPublisher{host: host}.readYAML(ctx)); err != nil {
			return chefRefusal{"records-broken", "The kitchen's records at " + tip + " do not pass: " + err.Error(), "Fix the records with a commit, then adopt that commit."}
		}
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
	record, _ := json.Marshal(map[string]any{"adoption": json.RawMessage(adoption), "signature": signature})
	if err := chefWritePrivate(filepath.Join(host.Grants, "plans-adoptions"), tip+".json", record); err != nil {
		return err
	}
	return initRecordWriterTip(journal, dest.Ref, tip)
}

// jstack chiperus grant --owner ACCOUNT, and jstack plans adopt COMMIT --owner ACCOUNT.
func runChefCLI(args []string) int {
	grant := len(args) == 4 && args[0] == "chiperus" && args[1] == "grant" && args[2] == "--owner" && initKeychainAccount.MatchString(args[3])
	adopt := len(args) == 5 && args[0] == "plans" && args[1] == "adopt" && args[3] == "--owner" && initKeychainAccount.MatchString(args[4])
	if !grant && !adopt {
		fmt.Fprintln(os.Stderr, "usage: jstack chiperus grant --owner ACCOUNT | jstack plans adopt COMMIT --owner ACCOUNT")
		return 2
	}
	refuse := func(err error) int {
		var refused chefRefusal
		if errors.As(err, &refused) {
			fmt.Fprintf(os.Stderr, "jstack %s: %s\nNext: %s\n", args[0], refused.Reason, refused.Next)
		} else {
			fmt.Fprintf(os.Stderr, "jstack %s: %v\n", args[0], err)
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
	if grant {
		granted, err := chefGrantActor(ctx, host, cwd, sign, chefKeychainStore)
		if err != nil {
			return refuse(err)
		}
		fmt.Printf("Granted Chiperus for kitchen %s, generation %d. Start Chiperus again to use it.\n", granted.Kitchen, granted.Generation)
		return 0
	}
	if err := chefAdopt(ctx, host, cwd, args[2], sign); err != nil {
		return refuse(err)
	}
	fmt.Printf("Adopted %s as the plans writer's tip.\n", args[2])
	return 0
}
