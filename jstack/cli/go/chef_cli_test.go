package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Signs every payload with key, as the Keychain signer does with the chef's key.
func chefTestSigner(key ed25519.PrivateKey) chefSignAll {
	return func(payloads ...[]byte) ([][]byte, error) {
		out := make([][]byte, len(payloads))
		for i, p := range payloads {
			out[i] = ed25519.Sign(key, p)
		}
		return out, nil
	}
}

// Makes the fixture's binding live by the cutover's signed fence and live envelopes, so the kitchen is bound.
func (f *chefFixture) live() *bindingFile {
	f.t.Helper()
	b, err := bindingRead(f.place.code)
	if err != nil || b == nil {
		f.t.Fatalf("binding read: %v", err)
	}
	for _, step := range []string{"fence", "live"} {
		body, _ := json.Marshal(cutoverRequest{step, strings.Repeat("0", 40)})
		raw := chefTestSign(f.t, f.key, chefEnvelopeSigned{Operation: "cutover-" + step, Destination: b.Binding.Kitchen, Verb: "plans cutover", Request: body, Time: f.now.Unix()})
		e, err := chefSigned(f.place.code, raw, "plans cutover", f.now)
		if err == nil {
			b, err = bindingApply(b, e, raw)
		}
		if err != nil {
			f.t.Fatalf("cutover %s: %v", step, err)
		}
	}
	b.Retired = &bindingRetired{Identity: codeIdentity(f.place.code), SourceRevision: strings.Repeat("0", 40)}
	data, _ := bindingMarshal(*b)
	os.WriteFile(bindingRecordPath(f.place.code.Common), data, 0600)
	if state, _ := bindingStateAt(f.place.code.Common); state != bindingLive {
		f.t.Fatalf("binding state %q, want live", state)
	}
	return b
}

func chefTestParse(t *testing.T, verb string, args ...string) chefCLIArgs {
	t.Helper()
	a, err := chefCLIParse(verb, append(args, "--operation", "op-1", "--owner", "chef"))
	if err != nil {
		t.Fatalf("parse %s: %v", verb, err)
	}
	return a
}

// Each verb's command line builds the request api-contract.md "Protected writes" names, field for field.
func TestChefCLIRequests(t *testing.T) {
	f := newChefFixture(t)
	code := f.place.code
	request := func(a chefCLIArgs, b *bindingFile) string {
		t.Helper()
		got, err := chefCLIRequest(f.place, a, b)
		if err != nil {
			t.Fatalf("%s: %v", a.verb, err)
		}
		data, _ := json.Marshal(got)
		return string(data)
	}
	check := func(verb, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s request\n got %s\nwant %s", verb, got, want)
		}
	}

	spec := "# Spec\n\n```requirements\n- { id: R-1, when: a, then: b }\n```\n"
	os.WriteFile(filepath.Join(code.Root, "spec.md"), []byte(spec), 0600)
	chefTestGit(t, "-C", code.Root, "add", "spec.md")
	chefTestGit(t, "-C", code.Root, "commit", "-qm", "spec")
	head := strings.TrimSpace(chefTestGit(t, "-C", code.Root, "rev-parse", "HEAD"))

	sign := chefTestParse(t, "binding sign", "--namespace", "demo", "--plans-root", f.plans.Root, "--plans-branch", "refs/heads/plans",
		"--integration-ref", "refs/heads/main", "--scope", "fixture")
	check("binding sign", request(sign, nil), fmt.Sprintf(`{"kitchen":%q,"namespace":"demo","code_root":%q,"code_identity":%q,"integration_ref":"refs/heads/main","plans_root":%q,"plans_identity":%q,"plans_branch":"refs/heads/plans","scope":"fixture"}`,
		kitchenID(code, "demo"), code.Root, codeIdentity(code), f.plans.Root, codeIdentity(f.plans)))

	dest := chefTestParse(t, "destinations set", "--code", code.Root+"=refs/heads/main", "--plans", f.plans.Root+"=refs/heads/plans")
	check("destinations set", request(dest, nil), fmt.Sprintf(`{"destinations":[{"kind":"code","root":%q,"branch":"refs/heads/main","identity":%q},{"kind":"plans","root":%q,"branch":"refs/heads/plans","identity":%q}]}`,
		code.Root, codeIdentity(code), f.plans.Root, codeIdentity(f.plans)))

	b := f.bind("fixture")
	scope := chefTestParse(t, "binding scope", "--path", "src", "--action", "open", "--path", "docs", "--action", "land", "--check-revision", head)
	check("binding scope", request(scope, b), fmt.Sprintf(`{"binding":%q,"paths":["src","docs"],"actions":["open","land"],"check_revision":%q}`, b.Digest, head))
	check("binding revoke", request(chefTestParse(t, "binding revoke"), b), fmt.Sprintf(`{"binding":%q}`, b.Digest))
	approve := chefTestParse(t, "approve spec", "--spec", "spec.md", "--revision", head)
	check("approve spec", request(approve, b), fmt.Sprintf(`{"spec":"spec.md","revision":%q,"requirements":%q}`, head, digestOf("- { id: R-1, when: a, then: b }")))
	check("events reset", request(chefTestParse(t, "events reset"), b), `{}`)

	// Every write needs its operation ID and exactly one way to sign.
	for _, args := range [][]string{
		{"--owner", "chef"},
		{"--operation", "x"},
		{"--operation", "x", "--owner", "chef", "--signed", "file"},
		{"--operation", "x", "--signed", "file", "--path", "src"},
		{"--operation", "x", "--owner", "chef", "--path", "src", "--action", "open"},
	} {
		if _, err := chefCLIParse("binding scope", args); err == nil {
			t.Errorf("binding scope %v parsed, want a usage error", args)
		}
	}
}

func TestChefCLISignedAndOwner(t *testing.T) {
	f := newChefFixture(t)
	dir := t.TempDir()

	// A pre-signed envelope from a file runs as the display's would.
	body, _ := json.Marshal(destinationsSetRequest{f.destinations()})
	file := filepath.Join(dir, "dest.json")
	os.WriteFile(file, chefTestSign(t, f.key, chefEnvelopeSigned{Operation: "dest-1", Destination: opAccount, Verb: "destinations set", Request: body, Time: f.now.Unix()}), 0600)
	env := chefCLIExec(f.place, chefCLIArgs{verb: "destinations set", operation: "dest-1", signed: file}, f.now, nil, nil, io.Discard)
	if env.Exit != 0 || env.Data.(opReply).ID != "account/chef/dest-1" {
		t.Fatalf("signed destinations set = %+v", env)
	}
	// The operation given must be the one signed.
	if env := chefCLIExec(f.place, chefCLIArgs{verb: "destinations set", operation: "other", signed: file}, f.now, nil, nil, io.Discard); env.Exit != 3 || env.Errors[0].Code != "wrong-operation" {
		t.Fatalf("signed under another operation = %+v, want refused wrong-operation", env)
	}

	// From stdin, a signed binding names its own kitchen by its namespace.
	body, _ = json.Marshal(f.bindingRequest("fixture"))
	wire := chefTestSign(t, f.key, chefEnvelopeSigned{Operation: "bind-1", Destination: kitchenID(f.place.code, f.ns), Verb: "binding sign", Request: body, Time: f.now.Unix()})
	env = chefCLIExec(f.place, chefCLIArgs{verb: "binding sign", operation: "bind-1", signed: "-"}, f.now, nil, bytes.NewReader(wire), io.Discard)
	if env.Exit != 0 {
		t.Fatalf("signed binding sign = %+v", env)
	}

	// With --owner jstack shows exactly what the chef's key signs, then signs it.
	var shown bytes.Buffer
	a := chefTestParse(t, "events reset")
	env = chefCLIExec(f.place, a, f.now, chefTestSigner(f.key), nil, &shown)
	want := fmt.Sprintf(`{"destination":%q,"operation":"op-1","request":{},"time":%d,"verb":"events reset"}`, kitchenID(f.place.code, f.ns), f.now.Unix())
	if env.Exit != 0 || !strings.Contains(shown.String(), want) {
		t.Fatalf("events reset = %+v, shown %q, want it to show %s", env, shown.String(), want)
	}
	// A retry repeats the operation ID and answers the first receipt.
	first, _ := json.Marshal(env.Data)
	again := chefCLIExec(f.place, a, f.now, chefTestSigner(f.key), nil, io.Discard)
	if second, _ := json.Marshal(again.Data); string(second) != string(first) {
		t.Fatalf("retry answered %s, want %s", second, first)
	}

	// approve requirement arrives at level 4.
	if code := runChefVerbCLI([]string{"approve", "requirement", "--json"}); code != 3 {
		t.Fatalf("approve requirement exited %d, want 3", code)
	}
}

func TestChefHooksBound(t *testing.T) {
	f := newChefFixture(t)
	f.bind("fixture")
	f.live()
	root := f.place.code.Root
	writeSkillFixture(t, filepath.Join(root, "kitchen", "git-hooks", "pre-commit"), "#!/bin/sh\n")
	chefTestGit(t, "-C", root, "config", "core.hooksPath", ".githooks")
	config := filepath.Join(f.place.code.Common, "config")
	before, _ := os.ReadFile(config)

	// Without an operation and a signature the bound kitchen refuses before reading approval or writing anything.
	for _, extra := range [][]string{nil, {"--operation", "hooks-1"}} {
		args := append([]string{"hooks", "--kitchen", root, "--runtime", "git"}, extra...)
		code := runCopyCLIWithApproval(args, func(string) (*adoptionJournal, error) {
			t.Fatal("an unsigned call read the approval")
			return nil, nil
		})
		if after, _ := os.ReadFile(config); code != 3 || !bytes.Equal(after, before) {
			t.Fatalf("unsigned %v exited %d; config changed: %v", extra, code, !bytes.Equal(after, before))
		}
	}

	a := chefCLIArgs{verb: "hooks git", operation: "hooks-1", owner: "chef"}
	env := chefHooksExec(f.place, nil, a, f.now, chefTestSigner(f.key), nil, io.Discard)
	if env.Exit != 0 {
		t.Fatalf("signed hooks = %+v", env)
	}
	local := func(key string) string {
		return strings.TrimSpace(chefTestGit(t, "-C", root, "config", "--local", "--get", key))
	}
	if local("core.hooksPath") != "kitchen/git-hooks" || local("jstack.hooks.chain") != ".githooks" {
		t.Fatalf("hooksPath %q chain %q", local("core.hooksPath"), local("jstack.hooks.chain"))
	}
	first, _ := json.Marshal(env.Data)
	again := chefHooksExec(f.place, nil, a, f.now, chefTestSigner(f.key), nil, io.Discard)
	if second, _ := json.Marshal(again.Data); string(second) != string(first) || local("jstack.hooks.chain") != ".githooks" {
		t.Fatalf("repeat answered %s, want %s, chain %q", second, first, local("jstack.hooks.chain"))
	}
}
