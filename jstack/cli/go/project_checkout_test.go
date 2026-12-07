package main

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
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
			reply, chefErr := execProjectChef(ctx, host, os.Args[2], input)
			done()
			os.Exit(writeProjectChef(os.Stdout, reply, chefErr))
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
	if err := initApprove(c, host.Grants, "sha256:"+strings.Repeat("a", 64), "fixture", "openai/fixture", "", host.Owner, program, func(pub ed25519.PublicKey, data []byte) ([]byte, error) {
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
