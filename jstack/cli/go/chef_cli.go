package main

// The chef's level 1 verbs from the command line (specifications/jstack/api-contract.md, "The CLI" and "Protected
// writes"). Each runs in the kitchen's main checkout as one signed envelope through chefRun:
//
//	jstack binding sign --namespace N --plans-root DIR --plans-branch refs/heads/B --integration-ref refs/heads/B --scope S
//	jstack binding scope --path P [--path P ...] --action A [--action A ...] --check-revision SHA
//	jstack binding revoke
//	jstack approve spec --spec PATH --revision SHA
//	jstack destinations set [--code ROOT=refs/heads/B ...] [--plans ROOT=refs/heads/B ...]
//	jstack events reset
//
// each with --operation ID, which the chef chooses and repeats to retry, and either --owner ACCOUNT, where jstack
// builds the request itself, shows exactly what it signs and signs it with the Keychain, or --signed FILE (- for
// stdin), an envelope signed elsewhere, as the display sends one. jstack hooks --runtime git and jstack init --image
// and --remove take the same options in a bound kitchen (chef_init.go for init).

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type chefCLIOpt struct{ name, value string }

// One chef verb's command line: verb is the envelope's verb, opts every option but the signing ones, in order.
type chefCLIArgs struct {
	verb, operation, owner, signed string
	asJSON                         bool
	opts                           []chefCLIOpt
}

func (a chefCLIArgs) get(name string) string {
	for _, o := range a.opts {
		if o.name == name {
			return o.value
		}
	}
	return ""
}

func (a chefCLIArgs) all(name string) []string {
	var values []string
	for _, o := range a.opts {
		if o.name == name {
			values = append(values, o.value)
		}
	}
	return values
}

// Each verb's options besides the signing ones: those given once, those that repeat, and which of them it needs.
type chefCLIVerb struct {
	single, repeat, required []string
	usage                    string
}

var chefCLIVerbs = map[string]chefCLIVerb{
	"binding sign": {single: []string{"namespace", "plans-root", "plans-branch", "integration-ref", "scope"},
		required: []string{"namespace", "plans-root", "plans-branch", "integration-ref", "scope"},
		usage:    "--namespace N --plans-root DIR --plans-branch refs/heads/B --integration-ref refs/heads/B --scope planning-only|fixture"},
	"binding scope": {single: []string{"check-revision"}, repeat: []string{"path", "action"}, required: []string{"path", "action", "check-revision"},
		usage: "--path P [--path P ...] --action A [--action A ...] --check-revision SHA"},
	"binding revoke":   {},
	"approve spec":     {single: []string{"spec", "revision"}, required: []string{"spec", "revision"}, usage: "--spec PATH --revision SHA"},
	"destinations set": {repeat: []string{"code", "plans"}, usage: "[--code ROOT=refs/heads/B ...] [--plans ROOT=refs/heads/B ...]"},
	"events reset":     {},
	"kitchen on":       {},
	"kitchen off":      {},
	"admit card":       {single: []string{"card"}, required: []string{"card"}, usage: "--card ID"},
	"station release":  {single: []string{"slice", "allocation", "head", "adopt-identity"}, required: []string{"slice", "allocation", "head"}, usage: "--slice SLICE --allocation ID --head SHA [--adopt-identity current]"},
	"station keep":     {single: []string{"slice", "allocation", "head"}, required: []string{"slice", "allocation", "head"}, usage: "--slice SLICE --allocation ID --head SHA"},
	"lookup":           {single: []string{"in"}, usage: "[--in kitchen|account]"},
}

const chefCLISigning = "--operation ID (--owner ACCOUNT | --signed FILE) [--json]"

// One verb's synopsis.
func chefCLIVerbUsage(verb string) string {
	return strings.Join(strings.Fields("jstack "+verb+" "+chefCLIVerbs[verb].usage+" "+chefCLISigning), " ")
}

func chefCLIUsage() string {
	verbs := make([]string, 0, len(chefCLIVerbs))
	for verb := range chefCLIVerbs {
		verbs = append(verbs, chefCLIVerbUsage(verb))
	}
	slices.Sort(verbs)
	return "usage: " + strings.Join(verbs, "\n       ")
}

func chefCLIParse(verb string, args []string) (chefCLIArgs, error) {
	spec := chefCLIVerbs[verb]
	a := chefCLIArgs{verb: verb}
	for i := 0; i < len(args); i++ {
		name, value, inline := strings.Cut(args[i], "=")
		name, isOption := strings.CutPrefix(name, "--")
		switch {
		case !isOption:
			return a, fmt.Errorf("unrecognised argument %q", args[i])
		case name == "json" && !inline:
			a.asJSON = true
			continue
		case !inline && i+1 == len(args):
			return a, fmt.Errorf("--%s needs a value", name)
		case !inline:
			i++
			value = args[i]
		}
		switch {
		case name == "operation":
			a.operation = value
		case name == "owner":
			a.owner = value
		case name == "signed":
			a.signed = value
		case slices.Contains(spec.single, name) && a.get(name) != "":
			return a, fmt.Errorf("--%s is given twice", name)
		case slices.Contains(spec.single, name) || slices.Contains(spec.repeat, name):
			a.opts = append(a.opts, chefCLIOpt{name, value})
		default:
			return a, fmt.Errorf("unknown option --%s", name)
		}
	}
	return a, chefCLICheck(a, spec.required)
}

// The signing options every chef verb takes, and the options it needs when jstack builds the request.
func chefCLICheck(a chefCLIArgs, required []string) error {
	switch {
	case a.operation == "":
		return errors.New("--operation ID is required: choose one, and repeat it to retry")
	case (a.owner == "") == (a.signed == ""):
		return errors.New("give either --owner ACCOUNT, to sign with the Keychain, or --signed FILE")
	case a.owner != "" && !initKeychainAccount.MatchString(a.owner):
		return errors.New("--owner must name a Keychain account")
	case a.signed != "" && len(a.opts) > 0:
		return errors.New("--signed carries the whole request; give no other options with it")
	}
	for _, need := range required {
		if a.signed == "" && a.get(need) == "" {
			return fmt.Errorf("--%s is required", need)
		}
	}
	return nil
}

// jstack binding, approve, destinations and events.
func runChefVerbCLI(args []string) int {
	if len(args) < 2 {
		fmt.Fprintln(os.Stderr, chefCLIUsage())
		return 2
	}
	verb := args[0] + " " + args[1]
	if verb == "approve requirement" {
		return chefCLIPrint(respond(verb, 3, nil, []problem{{"level", "jstack approve requirement arrives at jstack level 4, and this jstack is level 1; nothing changed",
			"Approve the whole spec: jstack approve spec --spec PATH --revision SHA " + chefCLISigning}}, nil), slices.Contains(args, "--json"))
	}
	if _, ok := chefCLIVerbs[verb]; !ok {
		fmt.Fprintf(os.Stderr, "%s\njstack: error: no verb %s\n", chefCLIUsage(), verb)
		return 2
	}
	if slices.Contains(args, "--help") || slices.Contains(args, "-h") {
		fmt.Println("usage: " + chefCLIVerbUsage(verb))
		return 0
	}
	a, err := chefCLIParse(verb, args[2:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "usage: %s\njstack: error: %v\n", chefCLIVerbUsage(verb), err)
		return 2
	}
	host, code, err := chefCLIHost(".")
	if err != nil {
		return chefCLIPrint(chefCLIFailed(verb, err), a.asJSON)
	}
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Minute)
	defer stop()
	place := chefPlace{ctx, code, filepath.Dir(host.Grants), host}
	if args[0] == "kitchen" || args[0] == "admit" || verb == "binding revoke" || verb == "binding scope" {
		// The switch, an admission and a revocation or rescope are written under the cook slots lock, so each launch's
		// admission, lease answer, card write and finalise decision is ordered before or after it.
		unlock, err := cookSlotsLock(code)
		if err != nil {
			return chefCLIPrint(chefCLIFailed(verb, err), a.asJSON)
		}
		defer unlock()
		if verb == "binding revoke" {
			defer allocationsEnd(code, "the chef revoked the binding")
		}
	}
	return chefCLIPrint(chefCLIExec(place, a, chefNow(), chefCLIKeychain(host, code, a.owner), os.Stdin, os.Stderr), a.asJSON)
}

// jstack lookup --operation ID [--in kitchen|account]: the chef's lookup of one of its own operations, in the
// kitchen's records or, with --in account, the owner account's. In a bound kitchen it runs under the plans lock, so a
// stranded Plans writer operation is recovered before it is looked up.
func runChefLookupCLI(args []string) int {
	if slices.Contains(args, "--help") || slices.Contains(args, "-h") {
		fmt.Println("usage: " + chefCLIVerbUsage("lookup"))
		return 0
	}
	a, err := chefCLIParse("lookup", args)
	if err != nil {
		fmt.Fprintf(os.Stderr, "usage: %s\njstack: error: %v\n", chefCLIVerbUsage("lookup"), err)
		return 2
	}
	host, code, err := chefCLIHost(".")
	if err != nil {
		return chefCLIPrint(chefCLIFailed("lookup", err), a.asJSON)
	}
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Minute)
	defer stop()
	w := plansWriter{place: chefPlace{ctx, code, filepath.Dir(host.Grants), host}, host: host, apply: installedPlansApply(host)}
	return chefCLIPrint(chefLookupExec(w, a, chefNow(), chefCLIKeychain(host, code, a.owner), os.Stdin, os.Stderr), a.asJSON)
}

func chefLookupExec(w plansWriter, a chefCLIArgs, now time.Time, sign chefSignAll, stdin io.Reader, stderr io.Writer) envelope {
	var route chefRoute
	var b *bindingFile
	switch a.get("in") {
	case "account":
		route = w.place.destinationsSet()
	case "", "kitchen":
		var err error
		if b, err = w.place.currentBinding(); err != nil {
			return chefCLIFailed(a.verb, err)
		}
		route = w.place.kitchenRoute("lookup", b.Binding.Kitchen)
	default:
		return chefCLIFailed(a.verb, refuse("bad-request", "--in takes kitchen or account, not "+a.get("in"), "Look up a kitchen operation, or one of the owner account's with --in account."))
	}
	route.Verb = "lookup"
	var wire []byte
	var err error
	if a.signed != "" {
		wire, err = chefCLIReadSigned(a.signed, stdin)
	} else {
		body, _ := json.Marshal(map[string]string{"operation": a.operation})
		wire, _, err = chefCLISign(chefEnvelopeSigned{a.operation, route.Destination, a.verb, body, now.Unix()}, sign, stderr)
	}
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	if b == nil {
		return chefCLIAnswer(w.place.code, a, route, wire, now)
	}
	var answer envelope
	_, err = w.locked(now, func(*bindingFile, initCheckout, *os.Root) (opReply, error) {
		answer = chefCLIAnswer(w.place.code, a, route, wire, now)
		return opReply{}, nil
	})
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	return answer
}

// The installed launcher and the checkout at dir. A chef write runs only from the installed launcher, as jstack init
// does, so a checkout's own binary refuses.
func chefCLIHost(dir string) (initHost, initCheckout, error) {
	host, err := initInstalled()
	if err == nil {
		err = host.local(filepath.Dir(host.Grants), true)
	}
	if err != nil {
		return host, initCheckout{}, refuse("launcher", err.Error(), "Run the installed jstack under ~/"+initLocalHome+"/bin.")
	}
	code, err := initIdentity(dir)
	return host, code, err
}

// Signs payloads with the chef's key from the Keychain, after checking it is the one in the checkout's owner.pub.
type chefSignAll func(payloads ...[]byte) ([][]byte, error)

func chefCLIKeychain(host initHost, code initCheckout, account string) chefSignAll {
	return func(payloads ...[]byte) ([][]byte, error) {
		git, err := initBoundGit(code)
		if err != nil {
			return nil, err
		}
		defer git.Close()
		public, err := initReadOwnerKey(git)
		if err != nil {
			return nil, err
		}
		return host.ownerSignAll(account, public, payloads...)
	}
}

// Runs one verb of chefCLIVerbs in place.
func chefCLIExec(place chefPlace, a chefCLIArgs, now time.Time, sign chefSignAll, stdin io.Reader, stderr io.Writer) envelope {
	var wire []byte
	namespace := a.get("namespace")
	if a.signed != "" {
		var err error
		if wire, err = chefCLIReadSigned(a.signed, stdin); err != nil {
			return chefCLIFailed(a.verb, err)
		}
		// The binding's destination comes from its namespace, so a signed binding names its own route.
		var peek struct {
			Envelope struct {
				Request struct {
					Namespace string `json:"namespace"`
				} `json:"request"`
			} `json:"envelope"`
		}
		json.Unmarshal(wire, &peek)
		namespace = peek.Envelope.Request.Namespace
	}
	route, b, err := chefCLIRoute(place, a.verb, namespace)
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	return chefCLIRunRoute(place, a, route, wire, func() (any, error) { return chefCLIRequest(place, a, b) }, now, sign, stderr)
}

// Signs the request build makes, unless wire was signed already, then verifies and runs it through route.
func chefCLIRunRoute(place chefPlace, a chefCLIArgs, route chefRoute, wire []byte, build func() (any, error), now time.Time, sign chefSignAll, stderr io.Writer) envelope {
	if place.code.Worktree != place.code.Root {
		return chefCLIFailed(a.verb, refuse("station", "jstack "+a.verb+" writes from the kitchen's main checkout, not a station or linked worktree",
			"cd "+shellQuote(place.code.Root)+" and run it again."))
	}
	if wire == nil {
		request, err := build()
		if err != nil {
			return chefCLIFailed(a.verb, err)
		}
		body, err := json.Marshal(request)
		if err != nil {
			return chefCLIFailed(a.verb, err)
		}
		if wire, _, err = chefCLISign(chefEnvelopeSigned{a.operation, route.Destination, a.verb, body, now.Unix()}, sign, stderr); err != nil {
			return chefCLIFailed(a.verb, err)
		}
	}
	return chefCLIAnswer(place.code, a, route, wire, now)
}

// Shows on stderr exactly what the chef's key signs, then signs it, and any extra payloads with the same key read.
func chefCLISign(e chefEnvelopeSigned, sign chefSignAll, stderr io.Writer, extra ...[]byte) ([]byte, [][]byte, error) {
	payload, err := chefEnvelopePayload(e)
	if err != nil {
		return nil, nil, err
	}
	fmt.Fprintf(stderr, "jstack signs as the chef:\n%s\n", payload[len(chefRequestDomain):])
	signatures, err := sign(append([][]byte{payload}, extra...)...)
	if err != nil {
		return nil, nil, err
	}
	if len(signatures) != 1+len(extra) {
		return nil, nil, errors.New("the signer did not sign every payload")
	}
	wire, err := json.Marshal(chefSignedWire{e, hex.EncodeToString(signatures[0])})
	return wire, signatures[1:], err
}

// Verifies wire as the chef's envelope for the verb and operation given, runs it through route, and answers the CLI
// envelope.
func chefCLIAnswer(code initCheckout, a chefCLIArgs, route chefRoute, wire []byte, now time.Time) envelope {
	e, err := chefSigned(code, wire, a.verb, now)
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	if e.Operation != a.operation {
		return chefCLIFailed(a.verb, refuse("wrong-operation", "The envelope is signed for operation "+e.Operation+", not "+a.operation,
			"Give the operation ID the envelope was signed for."))
	}
	if a.verb == "station release" || a.verb == "station keep" {
		unlock, err := cookSlotsLock(code)
		if err != nil {
			return chefCLIFailed(a.verb, err)
		}
		defer unlock()
	}
	reply, err := chefRun(route, wire, e, now)
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	switch reply.Status {
	case "done":
		return respond(a.verb, 0, reply, nil, nil)
	case "refused":
		return respond(a.verb, 3, reply, []problem{{reply.Code, reply.Reason, reply.Next}}, nil)
	}
	return respond(a.verb, 2, reply, []problem{{"open", "Operation " + reply.ID + " is recorded and another run is still carrying it", "repeat the same command"}}, nil)
}

// A verb that ended before an operation answered: refused when nothing could change, otherwise it could not run.
func chefCLIFailed(verb string, err error) envelope {
	var r refusal
	if errors.As(err, &r) {
		return respond(verb, 3, nil, []problem{{r.Code, r.Message, r.Fix}}, nil)
	}
	return respond(verb, 2, nil, []problem{{"failed", err.Error(), "repeat the same command once the cause is fixed"}}, nil)
}

func chefCLIPrint(env envelope, asJSON bool) int {
	if asJSON {
		if err := writeJSON(env, "  "); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 2
		}
		return env.Exit
	}
	if reply, ok := env.Data.(opReply); ok && env.Ok {
		fmt.Printf("jstack %s: done, operation %s\n", env.Verb, reply.ID)
	}
	for _, p := range env.Errors {
		fmt.Fprintf(os.Stderr, "jstack %s: %s: %s\nNext: %s\n", env.Verb, p.Code, p.Message, p.Fix)
	}
	return env.Exit
}

// A signed envelope from a file, or from stdin for -.
func chefCLIReadSigned(path string, stdin io.Reader) ([]byte, error) {
	if path != "-" {
		f, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		stdin = f
	}
	data, err := io.ReadAll(io.LimitReader(stdin, 1<<20))
	if err == nil && len(data) == 1<<20 {
		err = errors.New("the signed envelope is larger than 1 MiB")
	}
	return data, err
}

// The route a verb runs through, and the binding it acts on, if any.
func chefCLIRoute(place chefPlace, verb, namespace string) (chefRoute, *bindingFile, error) {
	switch verb {
	case "binding sign":
		if !bindingNamespace.MatchString(namespace) {
			return chefRoute{}, nil, refuse("bad-binding", "The namespace must be lower-case words joined by hyphens", "Choose a namespace such as my-kitchen.")
		}
		return place.bindingSign(namespace), nil, nil
	case "destinations set":
		return place.destinationsSet(), nil, nil
	}
	b, err := place.currentBinding()
	if err != nil {
		return chefRoute{}, nil, err
	}
	switch verb {
	case "binding scope":
		return place.bindingScope(b), b, nil
	case "binding revoke":
		return place.bindingRevoke(b), b, nil
	case "approve spec":
		return place.approveSpec(b), b, nil
	case "events reset":
		return place.eventsReset(b), b, nil
	case "kitchen on":
		return place.kitchenSwitch(b, "on"), b, nil
	case "kitchen off":
		return place.kitchenSwitch(b, "off"), b, nil
	case "admit card":
		return place.admitCard(b), b, nil
	case "station release":
		return place.releaseStation(b), b, nil
	case "station keep":
		return place.keepStation(b), b, nil
	}
	return chefRoute{}, nil, fmt.Errorf("no route for %s", verb)
}

// The request a verb signs, by the field names api-contract.md "Protected writes" gives, with every identity worked
// out from the checkouts as they are now.
func chefCLIRequest(place chefPlace, a chefCLIArgs, b *bindingFile) (any, error) {
	code := place.code
	switch a.verb {
	case "binding sign":
		root, identity, err := chefCLICheckout(a.get("plans-root"))
		if err != nil {
			return nil, refuse("bad-plans", err.Error(), "Name the plans checkout's main checkout root with --plans-root.")
		}
		ns := a.get("namespace")
		return bindingRequest{Kitchen: kitchenID(code, ns), Namespace: ns, CodeRoot: code.Root, CodeIdentity: codeIdentity(code),
			IntegrationRef: a.get("integration-ref"), PlansRoot: root, PlansIdentity: identity, PlansBranch: a.get("plans-branch"), Scope: a.get("scope")}, nil
	case "binding scope":
		return bindingScopeRequest{b.Digest, a.all("path"), a.all("action"), a.get("check-revision")}, nil
	case "binding revoke":
		return bindingRevokeRequest{b.Digest}, nil
	case "approve spec":
		digest, err := specRequirements(place.ctx, code, b.Binding.IntegrationRef, a.get("spec"), a.get("revision"))
		if err != nil {
			return nil, err
		}
		return approvalRequest{a.get("spec"), a.get("revision"), digest}, nil
	case "destinations set":
		req := destinationsSetRequest{Destinations: []destinationRequest{}}
		for _, o := range a.opts {
			at := strings.Index(o.value, "=refs/")
			if at < 0 {
				return nil, refuse("bad-destination", "--"+o.name+" takes ROOT=refs/heads/BRANCH, not "+o.value, "Name each checkout as ROOT=refs/heads/BRANCH.")
			}
			root, identity, err := chefCLICheckout(o.value[:at])
			if err != nil {
				return nil, refuse("bad-destination", err.Error(), "Name each checkout by its main checkout root.")
			}
			req.Destinations = append(req.Destinations, destinationRequest{o.name, root, o.value[at+1:], identity})
		}
		return req, nil
	case "events reset":
		return struct{}{}, nil
	case "kitchen on", "kitchen off":
		return map[string]string{"state": strings.TrimPrefix(a.verb, "kitchen ")}, nil
	case "admit card":
		return map[string]string{"card": a.get("card")}, nil
	case "station release":
		req := stationReleaseRequest{stationStop: stationStop{Slice: a.get("slice"), Allocation: a.get("allocation"), Head: a.get("head")}}
		if adopt := a.get("adopt-identity"); adopt != "" {
			if adopt != "current" || !initStationName.MatchString(req.Slice) {
				return nil, refuse("bad-request", "Identity adoption needs --adopt-identity current and a valid station key.", "Name the station with --slice.")
			}
			id, err := stationIdentityAt(stationPath(code, req.Slice))
			if err != nil {
				return nil, refuse("wrong-station", "Could not read both station directories: "+err.Error(), "Restore the standalone station before signing a release.")
			}
			req.Identity = &stationAdoption{Worktree: adoptedDirectory(id.Worktree), Git: adoptedDirectory(id.Git)}
		}
		return req, nil
	case "station keep":
		return stationStop{Slice: a.get("slice"), Allocation: a.get("allocation"), Head: a.get("head")}, nil
	}
	return nil, fmt.Errorf("no request for %s", a.verb)
}

// A checkout's absolute root as given, with symbolic links resolved, and the identity of its Git folder. A subfolder
// is kept as given, so the route refuses it rather than jstack quietly naming another root.
func chefCLICheckout(dir string) (string, string, error) {
	root, err := filepath.Abs(dir)
	if err == nil {
		root, err = filepath.EvalSymlinks(root)
	}
	if err != nil {
		return "", "", err
	}
	c, err := initIdentity(root)
	if err != nil {
		return "", "", err
	}
	return root, codeIdentity(c), nil
}

// Whether a binding makes route the chef's signed operation: a live binding does. A revoked or unreadable one refuses,
// as every older route refuses it; none, or one not yet live, leaves the route as it was.
func chefCLIBound(common, route string) (bool, error) {
	if state, err := bindingStateAt(common); err == nil && state == bindingLive {
		return true, nil
	}
	return false, legacyRouteRefusal(common, route, "")
}

// The request of jstack hooks --runtime git.
type hooksRequest struct {
	HooksPath string `json:"hooks_path"`
}

// jstack hooks --runtime git in a bound kitchen: git's core.hooksPath in the main checkout's Git config, whose write is
// the commit point. Before it, the adoption journal records what it replaces, so jstack init --remove can restore it,
// and jstack.hooks.chain keeps the replaced hooks running, as copyGitHooks does for an unbound kitchen.
func (c chefPlace) hooksGit(b *bindingFile, journal *adoptionJournal) chefRoute {
	r := c.kitchenRoute("hooks git", b.Binding.Kitchen)
	kitchen := c.code.Root
	r.Result = func(rec opRecord) any {
		return map[string]any{"runtime": "git", "hooks_path": rec.Effects[2].After, "was": copyNullable(rec.Effects[2].Before), "chain": copyNullable(rec.Effects[1].After)}
	}
	r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
		var req hooksRequest
		if strictDecode(e.Request, &req) != nil {
			return chefPrepared{}, refuse("bad-request", "The request must hold exactly hooks_path", "Run jstack hooks --runtime git.")
		}
		dir := req.HooksPath
		if !committed {
			if _, err := kitchenResolve(c.ctx, c.code, c.account); err != nil {
				return chefPrepared{}, err
			}
			if ships := copyGitHooksDir(kitchen); dir == "" || dir != ships {
				return chefPrepared{}, refuse("bad-request", "The signed hooks path "+dir+" is not the gate folder this kitchen ships, "+ships,
					"Sync jstack into the kitchen, then run jstack hooks --runtime git again under a new operation ID.")
			}
		}
		was, chain, _ := copyGitHooksChain(kitchen, dir)
		local := func(key string) func() (string, error) {
			return func() (string, error) {
				out, _ := copyGit(kitchen, "config", "--local", "--get", key)
				return copyTrim(out), nil
			}
		}
		set := func(key, value string) func() error {
			return func() error {
				_, err := copyGit(kitchen, "config", key, value)
				return err
			}
		}
		config := filepath.Join(c.code.Common, "config")
		journalFile := filepath.Join(c.code.Common, initAdoptionFile)
		recorded := func() (string, error) {
			if journal == nil {
				return "recorded", nil
			}
			change, ok := journal.state.Config["core.hooksPath"]
			if ok && adoptionKnown(change, adoptionStamp{Kind: "config", Value: dir}) {
				return "recorded", nil
			}
			return "", nil
		}
		effect := func(kind, target, after string, state func() (string, error), do func() error) chefEffect {
			return chefEffect{Target: target, After: after, State: state, Do: do, Evidence: eventEvidence{Kind: kind, Target: target, After: after}}
		}
		return chefPrepared{Effects: []chefEffect{
			effect("journal", journalFile, "recorded", recorded, func() error { return copyGitHooksJournal(journal, dir, was) }),
			effect("config", config+" jstack.hooks.chain", chain, local("jstack.hooks.chain"), set("jstack.hooks.chain", chain)),
			effect("config", config+" core.hooksPath", dir, local("core.hooksPath"), set("core.hooksPath", dir)),
		}, Commit: 2}, nil
	}
	return r
}

// jstack hooks --runtime git in a bound kitchen, from runCopyCLIWithApproval, which holds the approved journal.
func chefHooksCLI(kitchen string, journal *adoptionJournal, a chefCLIArgs) envelope {
	host, code, err := chefCLIHost(kitchen)
	if err != nil {
		return chefCLIFailed(a.verb, err)
	}
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Minute)
	defer stop()
	place := chefPlace{ctx, code, filepath.Dir(host.Grants), host}
	return chefHooksExec(place, journal, a, chefNow(), chefCLIKeychain(host, code, a.owner), os.Stdin, os.Stderr)
}

func chefHooksExec(place chefPlace, journal *adoptionJournal, a chefCLIArgs, now time.Time, sign chefSignAll, stdin io.Reader, stderr io.Writer) envelope {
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
	kitchen := place.code.Root
	return chefCLIRunRoute(place, a, place.hooksGit(b, journal), wire, func() (any, error) {
		dir := copyGitHooksDir(kitchen)
		if dir == "" {
			return nil, refuse("no-git-hooks", kitchen+" has no kitchen/git-hooks/", copyMissingSync(kitchen))
		}
		return hooksRequest{dir}, nil
	}, now, sign, stderr)
}
