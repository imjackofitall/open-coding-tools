package main

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The test executable is copied into a disposable login installation. Only
// locating that login is replaced; request handling uses the shipped functions.
func TestMain(m *testing.M) {
	exe, err := os.Executable()
	if err != nil || len(os.Args) < 3 || !strings.HasPrefix(os.Args[1], "__") ||
		(filepath.Base(exe) != "fixture-jstack" && !(filepath.Base(exe) == "jstack" && os.Args[1] == "__project-destination")) {
		os.Exit(m.Run())
	}
	home := filepath.Dir(filepath.Dir(exe))
	host := initHost{Home: home, Executable: exe, Grants: filepath.Join(home, "grants"), Owner: uint32(os.Getuid())}
	switch os.Args[1] {
	case "__fixture-register":
		err = fixtureProjectRegistration(host, os.Args[2])
	case "__project-read", "__fixture-short-read", "__project-publish":
		if len(os.Args) != 4 || !initInstallationID.MatchString(os.Args[2]) {
			err = fmt.Errorf("invalid fixture registration ID")
		} else {
			verb := "read"
			if os.Args[1] == "__project-publish" {
				verb = "publish"
			}
			deadline := projectReadTimeout
			if os.Args[1] == "__fixture-short-read" {
				deadline = time.Second
			}
			ctx, done := context.WithTimeout(context.Background(), deadline)
			err = execInstalledProject(ctx, host, verb, os.Args[2], os.Args[3], os.Stdin, os.Stdout)
			done()
		}
	case "__project-display":
		err = startInstalledProjectDisplay(host, os.Args[2:])
	case "__project-chef":
		var input []byte
		if input, err = io.ReadAll(io.LimitReader(os.Stdin, projectChefInput)); err == nil {
			ctx, done := context.WithTimeout(context.Background(), projectChefTimeout)
			reply, chefErr := execProjectChef(ctx, host, os.Args[2], input, time.Now())
			done()
			os.Exit(writeProjectChef(os.Stdout, reply, chefErr))
		}
	case "__fixture-actor-grant", "__fixture-actor-revoke", "__fixture-plans-adopt":
		// The chef's key is the fixture issuer on stdin; Chiperus's key is the public key the test names.
		var sign chefOwnerSign
		if sign, err = fixtureOwnerSigner(); err == nil {
			ctx, done := context.WithTimeout(context.Background(), projectChefTimeout)
			switch {
			case os.Args[1] == "__fixture-plans-adopt" && len(os.Args) == 4:
				err = chefAdopt(ctx, host, os.Args[2], os.Args[3], sign)
			case os.Args[1] == "__fixture-actor-grant" && len(os.Args) == 4, os.Args[1] == "__fixture-actor-revoke":
				public := ""
				if len(os.Args) == 4 {
					public = os.Args[3]
				}
				var grant chefActorGrant
				if grant, err = chefSetActor(ctx, host, os.Args[2], public, sign); err == nil {
					err = json.NewEncoder(os.Stdout).Encode(grant)
				}
			default:
				err = fmt.Errorf("unknown fixture arguments")
			}
			done()
		}
		if err != nil {
			os.Exit(writeProjectChef(os.Stdout, nil, err))
		}
	case "__fixture-events":
		// Appends the events on stdin to the kitchen's log, or with reset, starts a new epoch with an empty log.
		var code initCheckout
		if code, err = initIdentity(os.Args[2]); err == nil && len(os.Args) == 4 && os.Args[3] == "reset" {
			var log *eventLog
			if log, err = eventLockOpen(code); err == nil {
				err = errors.Join(os.Remove(filepath.Join(log.Dir, "log.jsonl")), eventWriteEpoch(log.Dir, fmt.Sprintf("%032x", time.Now().UnixNano())), log.Close())
			}
		} else if err == nil {
			var events []event
			if err = json.NewDecoder(os.Stdin).Decode(&events); err == nil {
				var log *eventLog
				if log, err = eventLockOpen(code); err == nil {
					err = errors.Join(eventAppendLocked(log, events), log.Close())
				}
			}
		}
	case "__fixture-writer-tip":
		// A plans commit made before the writer existed, recorded as the writer's own tip.
		var plans initCheckout
		if plans, err = initIdentity(os.Args[2]); err == nil && len(os.Args) == 4 {
			var journal *os.Root
			if journal, err = initOpenProjectPublishJournal(context.Background(), host, plans, os.Args[3]); err == nil {
				var tip string
				if tip, err = initLandingRefRead(context.Background(), plans, "show-ref", "--verify", "--hash", "--", os.Args[3]); err == nil {
					err = initRecordWriterTip(journal, os.Args[3], strings.TrimSpace(tip))
				}
				journal.Close()
			}
		}
	case "__project-destination":
		err = classifyInstalledProject(host, os.Args[2], os.Stdout)
	default:
		err = fmt.Errorf("unknown fixture command")
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(3)
	}
	os.Exit(0)
}

// Signs as the fixture owner, whose seed the test passes on stdin.
func fixtureOwnerSigner() (chefOwnerSign, error) {
	input, err := io.ReadAll(io.LimitReader(os.Stdin, 65))
	if err != nil {
		return nil, err
	}
	seed, err := hex.DecodeString(strings.TrimSpace(string(input)))
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, fmt.Errorf("expected the fixture owner's seed")
	}
	key := ed25519.NewKeyFromSeed(seed)
	return func(pub ed25519.PublicKey, data []byte) ([]byte, error) {
		if !key.Public().(ed25519.PublicKey).Equal(pub) {
			return nil, fmt.Errorf("wrong fixture owner")
		}
		return ed25519.Sign(key, data), nil
	}, nil
}

func fixtureProjectRegistration(host initHost, root string) error {
	c, err := initIdentity(root)
	if err != nil {
		return err
	}
	program, err := initProgramID(host.Executable)
	if err != nil {
		return err
	}
	input, err := io.ReadAll(io.LimitReader(os.Stdin, 65))
	if err != nil {
		return err
	}
	seed, err := hex.DecodeString(string(input))
	if err != nil || len(seed) != ed25519.SeedSize {
		return fmt.Errorf("expected the fixture owner's seed")
	}
	key := ed25519.NewKeyFromSeed(seed)
	if err := initApprove(c, host.Grants, strings.Repeat("e", 64), "sha256:"+strings.Repeat("a", 64), "fixture", "openai/fixture", "", host.Owner, program, func(pub ed25519.PublicKey, data []byte) ([]byte, error) {
		if !key.Public().(ed25519.PublicKey).Equal(pub) {
			return nil, fmt.Errorf("wrong fixture owner")
		}
		return ed25519.Sign(key, data), nil
	}); err != nil {
		return err
	}
	fmt.Println(strings.TrimSuffix(filepath.Base(initRecord(c, host.Grants)), ".json"))
	return nil
}

func TestProjectReadRequiresInstalledLauncher(t *testing.T) {
	t.Setenv("JSTACK_ROOT", t.TempDir())
	t.Setenv("PATH", t.TempDir())
	for _, verb := range []string{"__project-read", "__project-publish"} {
		if code := dispatch([]string{verb, strings.Repeat("a", 64), "alpha"}); code != 3 {
			t.Fatalf("a checkout binary ran %s with exit %d", verb, code)
		}
	}
}
