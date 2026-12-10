package main

import (
	"crypto/ed25519"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// R-JSTK-51: jstack gets the chef's key only from the helper beside its launcher, and signs nothing when the chef
// refuses, saying why. A stand-in speaks the helper's protocol (jstack/keychain): read --account ACCOUNT prints the
// seed and a newline, or says why on stderr and exits 1. The helper's own tests cover the sealing, and the
// fingerprint prompt itself is tested by hand.
func TestOwnerSignAsksTheHelperForEachUse(t *testing.T) {
	seed := strings.Repeat("ab", 32)
	raw, _ := hex.DecodeString(seed)
	public := ed25519.NewKeyFromSeed(raw).Public().(ed25519.PublicKey)

	// A launcher's folder with the stand-in helper beside it, when given one.
	host := func(t *testing.T, helper string, mode os.FileMode) initHost {
		base, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		os.MkdirAll(filepath.Join(base, "bin"), 0o700)
		if helper != "" {
			os.WriteFile(filepath.Join(base, "bin", "owner-key"), []byte(helper), 0o700)
			os.Chmod(filepath.Join(base, "bin", "owner-key"), mode)
		}
		return initHost{Home: base, Executable: filepath.Join(base, "bin", "jstack"), Owner: uint32(os.Getuid())}
	}
	gives := func(key string) string {
		return "#!/bin/sh\nprintf '%s\\n' \"$*\" > \"$HOME/asked\"\nprintf '%s\\n' " + key + "\n"
	}

	t.Run("signs with the key the helper gives", func(t *testing.T) {
		signature, err := host(t, gives(seed), 0o700).ownerSign("plate", public, []byte("grant"))
		if err != nil || !ed25519.Verify(public, []byte("grant"), signature) {
			t.Fatalf("signature %x, %v", signature, err)
		}
	})
	t.Run("asks the helper to read the account's key", func(t *testing.T) {
		h := host(t, gives(seed), 0o700)
		h.ownerSign("plate", public, []byte("grant"))
		if asked, _ := os.ReadFile(filepath.Join(h.Home, "asked")); string(asked) != "read --account plate\n" {
			t.Fatalf("asked %q", asked)
		}
	})
	t.Run("signs nothing when the chef refuses, saying why", func(t *testing.T) {
		refused := "#!/bin/sh\necho 'owner-key: your key for plate was not unlocked: Canceled by user.' >&2\nexit 1\n"
		signature, err := host(t, refused, 0o700).ownerSign("plate", public, []byte("grant"))
		if signature != nil || err == nil || err.Error() != "nothing was signed, as the chef's key was not given: owner-key: your key for plate was not unlocked: Canceled by user." {
			t.Fatalf("signature %x, %v", signature, err)
		}
	})
	t.Run("signs nothing with another key than the checkout's", func(t *testing.T) {
		_, err := host(t, gives(strings.Repeat("cd", 32)), 0o700).ownerSign("plate", public, []byte("grant"))
		if err == nil || err.Error() != "the chef's key does not match this checkout's owner key" {
			t.Fatal(err)
		}
	})
	t.Run("names the installer when there is no helper", func(t *testing.T) {
		_, err := host(t, "", 0).ownerSign("plate", public, []byte("grant"))
		if err == nil || !strings.Contains(err.Error(), "install-account.sh") {
			t.Fatal(err)
		}
	})
	t.Run("never runs a helper another user could change", func(t *testing.T) {
		_, err := host(t, gives(seed), 0o722).ownerSign("plate", public, []byte("grant"))
		if err == nil || !strings.Contains(err.Error(), "not writable by other users") {
			t.Fatal(err)
		}
	})
}
