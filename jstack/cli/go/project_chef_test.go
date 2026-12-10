package main

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"strings"
	"testing"
)

// The actor envelope's fixed vector, which chipolata/native/src/chef.rs and jstack/cli/chef.test.ts assert too: the
// seed 01..20, one trail_append envelope with a non-ASCII and a control character, its RFC 8785 canonical bytes, and
// the Ed25519 signature over "jstack-chiperus-request-v1\x00" and those bytes.
const (
	chefVectorSeed      = "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20"
	chefVectorPublic    = "79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664"
	chefVectorCanonical = "7b2264657374696e6174696f6e223a2270696c6f742e30313233343536373839616263646566222c226f7065726174696f6e223a22722d31222c2272657175657374223a7b2263617264223a2250494c2d31222c226465636973696f6e223a226f70656e206120736c696365222c2265766964656e6365223a22636172642050494c2d3120c3a920e280a8222c226f7065726174696f6e223a226f702d31222c227068617365223a22706c616e6e6564222c2272657175657374223a22722d31222c22726573756c74223a22222c22776879223a227265616479205c7530303166227d2c2274696d65223a313830303030303030302c2276657262223a22747261696c5f617070656e64227d"
	chefVectorSignature = "ef9502768d7df310099bf35fe930730b0c9abca7ac57346930ce0c943e52449be1829b510aa113f4147df425a8e5aaeae62ad001cf92533a1f8e27dc0eb58900"
)

// R-JSTK-21: the broker verifies Chiperus's request over the frozen envelope, byte for byte as the other side signs it.
func TestChiperusActorEnvelopeVector(t *testing.T) {
	seed, _ := hex.DecodeString(chefVectorSeed)
	key := ed25519.NewKeyFromSeed(seed)
	if got := hex.EncodeToString(key.Public().(ed25519.PublicKey)); got != chefVectorPublic {
		t.Fatalf("public key = %s", got)
	}
	request := json.RawMessage(`{"request":"r-1","operation":"op-1","phase":"planned","card":"PIL-1","decision":"open a slice","why":"ready \u001f","evidence":"card PIL-1 é ` + "\u2028" + `","result":""}`)
	canonical, err := canonicalJSON(request)
	if err != nil {
		t.Fatal(err)
	}
	e := chefEnvelopeSigned{Operation: "r-1", Destination: "pilot.0123456789abcdef", Verb: "trail_append", Request: canonical, Time: 1_800_000_000}
	payload, err := chefActorPayload(e)
	if err != nil {
		t.Fatal(err)
	}
	if want, _ := hex.DecodeString(chefVectorCanonical); string(payload) != chefActorDomain+string(want) {
		t.Fatalf("signed bytes = %q, want the domain tag and the vector's canonical bytes", payload)
	}
	if got := hex.EncodeToString(ed25519.Sign(key, payload)); got != chefVectorSignature {
		t.Fatalf("signature = %s, want the vector's", got)
	}
	// The same envelope under the chef's domain tag is not Chiperus's request.
	chef, _ := chefEnvelopePayload(e)
	signature, _ := hex.DecodeString(chefVectorSignature)
	if ed25519.Verify(key.Public().(ed25519.PublicKey), chef, signature) {
		t.Fatal("the actor's signature verified under the chef's domain tag")
	}
}

// What durable means: every ref write runs with Git syncing objects and refs by fsync, whatever the checkout's own
// config says.
func TestRefWritesPinGitSyncs(t *testing.T) {
	c, _ := chefTestKitchen(t)
	chefTestGit(t, "-C", c.Root, "config", "core.fsync", "none")
	chefTestGit(t, "-C", c.Root, "config", "core.fsyncMethod", "batch")
	for key, want := range map[string]string{"core.fsync": "objects,reference", "core.fsyncMethod": "fsync"} {
		got, err := initLandingRefRead(t.Context(), c, "config", "--get", key)
		if err != nil || strings.TrimSpace(got) != want {
			t.Errorf("%s = %q, %v; want %s", key, got, err, want)
		}
	}
}
