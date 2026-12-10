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
	"strconv"
	"strings"
	"testing"
	"time"
)

// The verbs bin/jstack answers: the broker's routes Chipolata and the display call, and the chef's CLI verbs.
var fixtureInstalledVerbs = map[string]bool{"__project-chef": true, "__project-read": true, "__project-publish": true,
	"__project-destination": true, "init": true, "hooks": true, "plans": true, "station": true}

// The test executable is copied into a disposable login installation. Only
// locating that login is replaced; request handling uses the shipped functions.
// Installed as bin/jstack, it is the account's own launcher: the broker's routes
// and the CLI verbs a chef runs there reach their real entry points.
func TestMain(m *testing.M) {
	// Run from a Play Pen pane, the tests and the fixture launcher they start must never open a pane in the real
	// Play Pen. A test that wants one sets PLAY_PEN_MCP to its own server.
	os.Unsetenv("PLAY_PEN_MCP")
	exe, err := os.Executable()
	name := ""
	if err == nil {
		name = filepath.Base(exe)
	}
	switch {
	case name == "jstack" && len(os.Args) >= 3 && fixtureInstalledVerbs[os.Args[1]]:
	case name == "jstack" && len(os.Args) >= 2 && !strings.HasPrefix(os.Args[1], "-test."):
		// The installed name runs no test: anything else asked of it is refused, as a verb it does not have.
		fmt.Fprintln(os.Stderr, "fixture: the installed launcher refuses", os.Args[1])
		os.Exit(2)
	case name != "fixture-jstack" || len(os.Args) < 3 || !strings.HasPrefix(os.Args[1], "__"):
		os.Exit(m.Run())
	}
	home := filepath.Dir(filepath.Dir(exe))
	// The installation is <HOME>/Library/Application Support/jstack, so the owner's home is three folders up from it.
	host := initHost{Home: filepath.Dir(filepath.Dir(filepath.Dir(home))), Executable: exe, Grants: filepath.Join(home, "grants"), Owner: uint32(os.Getuid())}
	// The wake notice goes to the fixture's owner account, never the real one.
	eventAccount = func() (string, error) { return home, nil }
	// A level 2 test shortens the launch patience by writing it to its home, as a Go duration.
	if text, err := os.ReadFile(filepath.Join(host.Home, "fixture-patience")); err == nil {
		if d, err := time.ParseDuration(strings.TrimSpace(string(text))); err == nil {
			launchPatience = d
		}
	}
	// A level 3 test shortens how long one check may run, the same way.
	if text, err := os.ReadFile(filepath.Join(host.Home, "fixture-run-limit")); err == nil {
		if d, err := time.ParseDuration(strings.TrimSpace(string(text))); err == nil {
			runLimit = d
		}
	}
	// A test of another level's rules sets the broker's level by writing it to its home.
	if text, err := os.ReadFile(filepath.Join(host.Home, "fixture-level")); err == nil {
		if n, err := strconv.Atoi(strings.TrimSpace(string(text))); err == nil {
			jstackLevel = n
		}
	}
	// A test stops a broker it does not start itself, such as Chiperus's, at a named crash point the same way.
	if text, err := os.ReadFile(filepath.Join(host.Home, "fixture-crash-at")); err == nil {
		os.Setenv("JSTACK_CRASH_AT", strings.TrimSpace(string(text)))
	}
	// The login account is the one whose installation holds this executable, so initInstalled finds it here. No
	// fixture run reads the chef's key: every owner signature (ownerSignAll) reads it through this, which refuses.
	initAccountHome = func() (string, error) { return filepath.Dir(filepath.Dir(filepath.Dir(home))), nil }
	initKeychainSecret = func(context.Context, initHost, string) ([]byte, error) {
		return nil, errors.New("fixture: the Keychain is never read")
	}
	switch os.Args[1] {
	case "init", "hooks", "plans", "station":
		// The CLI verbs, through the shipped dispatcher, as the chef runs them from the installed launcher.
		os.Exit(dispatch(os.Args[1:]))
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
		if len(os.Args) != 4 {
			err = fmt.Errorf("usage: __project-chef ROUTE ROOT")
		} else if input, err = io.ReadAll(io.LimitReader(os.Stdin, projectChefInput)); err == nil {
			ctx, done := context.WithTimeout(context.Background(), projectChefTimeout)
			reply, chefErr := execProjectChef(ctx, host, os.Args[2], os.Args[3], input, time.Now())
			done()
			code := writeProjectChef(os.Stdout, reply, chefErr)
			fixtureRecordCall(home, os.Args[2], input, code)
			os.Exit(code)
		}
	case "__launch-cook":
		if len(os.Args) != 4 {
			err = fmt.Errorf("usage: __launch-cook ROOT ALLOCATION")
		} else {
			os.Exit(runLaunchCook(host, os.Args[2], os.Args[3]))
		}
	case "__main-check":
		if len(os.Args) != 7 {
			err = fmt.Errorf("usage: __main-check ROOT OPERATION LANDING COMMIT AUTHORITY")
		} else {
			os.Exit(runMainCheck(host, os.Args[2], os.Args[3], os.Args[4], os.Args[5], os.Args[6]))
		}
	case "__fixture-actor-grant", "__fixture-actor-revoke", "__fixture-plans-adopt", "__fixture-plans-write", "__fixture-bind", "__fixture-binding-scope", "__fixture-approve", "__fixture-kitchen", "__fixture-binding-revoke", "__fixture-admit":
		// The chef's key is the fixture issuer on stdin; Chiperus's key is the public key the test names.
		var key ed25519.PrivateKey
		if key, err = fixtureOwnerKey(); err == nil {
			sign := func(pub ed25519.PublicKey, data []byte) ([]byte, error) {
				if !key.Public().(ed25519.PublicKey).Equal(pub) {
					return nil, fmt.Errorf("wrong fixture owner")
				}
				return ed25519.Sign(key, data), nil
			}
			ctx, done := context.WithTimeout(context.Background(), projectChefTimeout)
			switch {
			case os.Args[1] == "__fixture-binding-scope" && len(os.Args) == 3:
				err = fixtureRescope(ctx, host, os.Args[2], key, "", []string{"spec.md"})
			case os.Args[1] == "__fixture-binding-scope" && len(os.Args) > 4:
				err = fixtureRescope(ctx, host, os.Args[2], key, os.Args[3], os.Args[4:])
			case os.Args[1] == "__fixture-approve" && len(os.Args) == 4:
				err = fixtureChefVerb(ctx, host, os.Args[2], key, "approve", os.Args[3])
			case os.Args[1] == "__fixture-kitchen" && len(os.Args) == 4:
				err = fixtureChefVerb(ctx, host, os.Args[2], key, "kitchen", os.Args[3])
			case os.Args[1] == "__fixture-admit" && len(os.Args) == 4:
				err = fixtureChefVerb(ctx, host, os.Args[2], key, "admit", os.Args[3])
			case os.Args[1] == "__fixture-binding-revoke" && len(os.Args) == 3:
				err = fixtureChefVerb(ctx, host, os.Args[2], key, "revoke", "")
			case os.Args[1] == "__fixture-bind" && (len(os.Args) == 5 || len(os.Args) == 6 && os.Args[5] == "pending"):
				err = fixtureBind(ctx, host, os.Args[2], os.Args[3], os.Args[4], len(os.Args) == 5, key)
			case os.Args[1] == "__fixture-plans-adopt" && len(os.Args) == 4:
				err = fixtureAdopt(ctx, host, os.Args[2], os.Args[3], key)
			case os.Args[1] == "__fixture-plans-write" && len(os.Args) == 4:
				var reply opReply
				if reply, err = fixturePlansWrite(ctx, host, os.Args[2], os.Args[3], key); err == nil {
					err = json.NewEncoder(os.Stdout).Encode(reply)
				}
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

// The fixture owner's key, whose seed the test passes on stdin.
func fixtureOwnerKey() (ed25519.PrivateKey, error) {
	input, err := io.ReadAll(io.LimitReader(os.Stdin, 65))
	if err != nil {
		return nil, err
	}
	seed, err := hex.DecodeString(strings.TrimSpace(string(input)))
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, fmt.Errorf("expected the fixture owner's seed")
	}
	return ed25519.NewKeyFromSeed(seed), nil
}

// Appends one line per chef call to chef-calls.jsonl in the fixture's account: the route, the envelope's operation
// and request, and the exit code. A scenario reads it to see what its Chiperus sent, across restarts.
func fixtureRecordCall(home, route string, input []byte, code int) {
	var wire struct {
		Envelope struct {
			Operation string          `json:"operation"`
			Request   json.RawMessage `json:"request"`
		} `json:"envelope"`
	}
	_ = json.Unmarshal(input, &wire)
	line, _ := json.Marshal(map[string]any{"route": route, "operation": wire.Envelope.Operation, "request": wire.Envelope.Request, "exit": code})
	f, err := os.OpenFile(filepath.Join(home, "chef-calls.jsonl"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	_, _ = f.Write(append(line, '\n'))
	_ = f.Close()
}

// A chef envelope for verb, signed with the fixture owner's key, and its verified form.
func fixtureSign(code initCheckout, key ed25519.PrivateKey, verb, op, destination string, request any, now time.Time) ([]byte, chefEnvelopeSigned, error) {
	body, err := json.Marshal(request)
	if err != nil {
		return nil, chefEnvelopeSigned{}, err
	}
	signed, err := chefSign(chefEnvelopeSigned{op, destination, verb, body, now.Unix()}, func(p []byte) ([]byte, error) { return ed25519.Sign(key, p), nil })
	if err != nil {
		return nil, chefEnvelopeSigned{}, err
	}
	e, err := chefSigned(code, signed, verb, now)
	return signed, e, err
}

// Binds the code checkout at codeRoot to the plans checkout at plansRoot under namespace, as a fixture binding: the
// chef's destinations set and binding sign run through their routes, leaving it pending. With live, the cutover's
// fence and live envelopes, signed as the cutover signs them, are then applied to the record without its copy, since
// the fixture's plans already hold the kitchen's records.
func fixtureBind(ctx context.Context, host initHost, codeRoot, plansRoot, namespace string, live bool, key ed25519.PrivateKey) error {
	code, err := initIdentity(codeRoot)
	if err != nil {
		return err
	}
	plans, err := initIdentity(plansRoot)
	if err != nil {
		return err
	}
	branch := func(c initCheckout) (string, error) {
		out, err := initLandingRefRead(ctx, c, "symbolic-ref", "HEAD")
		return strings.TrimSpace(out), err
	}
	codeRef, err := branch(code)
	if err != nil {
		return err
	}
	plansRef, err := branch(plans)
	if err != nil {
		return err
	}
	now, place := time.Now(), chefPlace{ctx, code, filepath.Dir(host.Grants), host}
	run := func(route chefRoute, verb, op string, request any) error {
		signed, e, err := fixtureSign(code, key, verb, op, route.Destination, request, now)
		if err != nil {
			return err
		}
		reply, err := chefRun(route, signed, e, now)
		if err == nil && reply.Status != "done" {
			err = fmt.Errorf("%s: %+v", verb, reply)
		}
		return err
	}
	if err := run(place.destinationsSet(), "destinations set", "fixture-destinations", destinationsSetRequest{[]destinationRequest{
		{"code", code.Root, codeRef, codeIdentity(code)}, {"plans", plans.Root, plansRef, codeIdentity(plans)},
	}}); err != nil {
		return err
	}
	kitchen := kitchenID(code, namespace)
	if err := run(place.bindingSign(namespace), "binding sign", "fixture-bind", bindingRequest{kitchen, namespace, code.Root, codeIdentity(code),
		codeRef, plans.Root, codeIdentity(plans), plansRef, "fixture"}); err != nil {
		return err
	}
	b, err := bindingRead(code)
	if err != nil || !live {
		return err
	}
	revision, err := initLandingRefRead(ctx, code, "rev-parse", "HEAD")
	if err != nil {
		return err
	}
	for _, step := range []string{"fence", "live"} {
		signed, e, err := fixtureSign(code, key, "plans cutover", "fixture-"+step, kitchen, cutoverRequest{step, strings.TrimSpace(revision)}, now)
		if err != nil {
			return err
		}
		if b, err = bindingApply(b, e, signed); err != nil {
			return err
		}
	}
	b.Retired = &bindingRetired{codeIdentity(code), strings.TrimSpace(revision)}
	data, err := bindingMarshal(*b)
	if err != nil {
		return err
	}
	return os.WriteFile(bindingRecordPath(code.Common), data, 0600)
}

// Adopts commit as the plans writer's tip through jstack plans adopt, signed as the fixture chef.
func fixtureAdopt(ctx context.Context, host initHost, codeRoot, commit string, key ed25519.PrivateKey) error {
	code, err := initIdentity(codeRoot)
	if err != nil {
		return err
	}
	b, err := bindingRead(code)
	if err != nil || b == nil {
		return fmt.Errorf("the fixture has no binding: %v", err)
	}
	now := time.Now()
	signed, _, err := fixtureSign(code, key, "plans adopt", fmt.Sprintf("fixture-adopt-%d", now.UnixNano()), b.Binding.Kitchen, map[string]string{"commit": commit}, now)
	if err != nil {
		return err
	}
	w := plansWriter{place: chefPlace{ctx, code, filepath.Dir(host.Grants), host}, host: host}
	reply, err := w.adopt(signed, now)
	if err == nil && reply.Status != "done" {
		err = refusal{reply.Code, reply.Reason, reply.Next}
	}
	return err
}

// The chef's board edit, jstack plans write with the request JSON given, signed as the fixture chef, through the
// installed card rules.
func fixturePlansWrite(ctx context.Context, host initHost, codeRoot, request string, key ed25519.PrivateKey) (opReply, error) {
	code, err := initIdentity(codeRoot)
	if err != nil {
		return opReply{}, err
	}
	b, err := bindingRead(code)
	if err != nil || b == nil {
		return opReply{}, fmt.Errorf("the fixture has no binding: %v", err)
	}
	now := time.Now()
	signed, _, err := fixtureSign(code, key, "plans write", fmt.Sprintf("fixture-write-%d", now.UnixNano()), b.Binding.Kitchen, json.RawMessage(request), now)
	if err != nil {
		return opReply{}, err
	}
	w := plansWriter{place: chefPlace{ctx, code, filepath.Dir(host.Grants), host}, host: host, apply: installedPlansApply(host)}
	reply, err := w.write(signed, now)
	if err == nil && reply.Status != "done" {
		err = refusal{reply.Code, reply.Reason, reply.Next}
	}
	return reply, err
}

// Signs a new managed scope for the binding, which raises its generation and leaves it live: open and publish on
// paths at revision, or at the integration ref's tip when revision is empty.
func fixtureRescope(ctx context.Context, host initHost, codeRoot string, key ed25519.PrivateKey, revision string, paths []string) error {
	code, err := initIdentity(codeRoot)
	if err != nil {
		return err
	}
	b, err := bindingRead(code)
	if err != nil || b == nil {
		return fmt.Errorf("the fixture has no binding: %v", err)
	}
	if revision == "" {
		head, err := initLandingRefRead(ctx, code, "rev-parse", b.Binding.IntegrationRef)
		if err != nil {
			return err
		}
		revision = strings.TrimSpace(head)
	}
	now, place := time.Now(), chefPlace{ctx, code, filepath.Dir(host.Grants), host}
	// As the chef's binding scope does, under the cook slots lock.
	unlock, err := cookSlotsLock(code)
	if err != nil {
		return err
	}
	defer unlock()
	route := place.bindingScope(b)
	signed, e, err := fixtureSign(code, key, "binding scope", fmt.Sprintf("fixture-scope-%d", now.UnixNano()), route.Destination,
		bindingScopeRequest{b.Digest, paths, []string{"open", "publish"}, revision}, now)
	if err != nil {
		return err
	}
	reply, err := chefRun(route, signed, e, now)
	if err == nil && reply.Status != "done" {
		err = refusal{reply.Code, reply.Reason, reply.Next}
	}
	return err
}

// One more of the chef's signed verbs on the fixture: approve spec SPEC at the integration ref's tip, kitchen on or
// off under the cook slots lock, or binding revoke.
func fixtureChefVerb(ctx context.Context, host initHost, codeRoot string, key ed25519.PrivateKey, verb, arg string) error {
	code, err := initIdentity(codeRoot)
	if err != nil {
		return err
	}
	b, err := bindingRead(code)
	if err != nil || b == nil {
		return fmt.Errorf("the fixture has no binding: %v", err)
	}
	now, place := time.Now(), chefPlace{ctx, code, filepath.Dir(host.Grants), host}
	op := fmt.Sprintf("fixture-%s-%d", verb, now.UnixNano())
	var route chefRoute
	var request any
	switch verb {
	case "approve":
		head, err := initLandingRefRead(ctx, code, "rev-parse", b.Binding.IntegrationRef)
		if err != nil {
			return err
		}
		digest, err := specRequirements(ctx, code, b.Binding.IntegrationRef, arg, strings.TrimSpace(head))
		if err != nil {
			return err
		}
		route, request = place.approveSpec(b), approvalRequest{arg, strings.TrimSpace(head), digest}
	case "kitchen":
		unlock, err := cookSlotsLock(code)
		if err != nil {
			return err
		}
		defer unlock()
		route, request = place.kitchenSwitch(b, arg), map[string]string{"state": arg}
	case "admit":
		unlock, err := cookSlotsLock(code)
		if err != nil {
			return err
		}
		defer unlock()
		route, request = place.admitCard(b), map[string]string{"card": arg}
	case "revoke":
		unlock, err := cookSlotsLock(code)
		if err != nil {
			return err
		}
		defer unlock()
		defer allocationsEnd(code, "the chef revoked the binding")
		route, request = place.bindingRevoke(b), bindingRevokeRequest{b.Digest}
	}
	signed, e, err := fixtureSign(code, key, route.Verb, op, route.Destination, request, now)
	if err != nil {
		return err
	}
	reply, err := chefRun(route, signed, e, now)
	if err == nil && reply.Status != "done" {
		err = refusal{reply.Code, reply.Reason, reply.Next}
	}
	return err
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
