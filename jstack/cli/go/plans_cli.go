package main

// jstack plans: where, write, adopt and cutover. where reads only. The rest are the chef's signed operations: each
// takes --operation ID and either --signed FILE|- (a wire envelope, as the display sends) or, for adopt and cutover,
// --owner ACCOUNT, signed here with the chef's key from the Keychain.

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// jstack plans adopt: accepts a plans commit the writer did not make, once the records at it pass whole, by recording
// it as the writer's tip. Its commit point is that record's replacement.
func (w plansWriter) adopt(signed []byte, now time.Time) (opReply, error) {
	e, err := chefSigned(w.place.code, signed, "plans adopt", now)
	if err != nil {
		return opReply{}, err
	}
	return w.locked(func(b *bindingFile, plans initCheckout, journal *os.Root) (opReply, error) {
		ctx, ref := w.place.ctx, b.Binding.PlansBranch
		target := filepath.Join(plansJournalDir(w.host, plans), initWriterTip)
		r := w.place.kitchenRoute("plans adopt", b.Binding.Kitchen)
		r.Result = func(rec opRecord) any {
			var req struct{ Commit string }
			json.Unmarshal(rec.Request, &req)
			return map[string]string{"adopted": req.Commit, "branch": ref}
		}
		r.Prepare = func(e chefEnvelopeSigned, signed json.RawMessage, committed bool) (chefPrepared, error) {
			var req struct {
				Commit string `json:"commit"`
			}
			if strictDecode(e.Request, &req) != nil || !initCommitID.MatchString(req.Commit) {
				return chefPrepared{}, refuse("bad-request", "An adoption is {commit}, a full commit ID", "Name the plans branch's tip by its full commit ID.")
			}
			content, _ := json.Marshal(initPlansWriterTip{ref, req.Commit})
			effect := chefFileEffect(target, content)
			effect.Do = func() error { return initRecordWriterTip(journal, ref, req.Commit) }
			prepared := chefPrepared{Effects: []chefEffect{effect}}
			if committed {
				return prepared, nil
			}
			if _, err := kitchenResolve(ctx, w.place.code, w.place.account); err != nil {
				return chefPrepared{}, err
			}
			tip, err := initLandingRefRead(ctx, plans, "rev-parse", "--verify", "-q", ref+"^{commit}")
			if tip = strings.TrimSpace(tip); err != nil || tip != req.Commit {
				return chefPrepared{}, refuse("not-the-tip", req.Commit+" is not the plans branch's tip, "+tip, "Adopt the tip, or move the plans branch first.")
			}
			trail := ".plans/" + b.Binding.Namespace + "/trail"
			if where, err := plansWhere(ctx, w.place.code, w.place.account); err == nil && where.Layout == "standalone" {
				if rel, err := filepath.Rel(plans.Root, where.Shared["trail"]); err == nil {
					trail = rel
				}
			}
			dest := chefDestination{Plans: plans, Ref: ref, Project: b.Binding.Kitchen, Namespace: ".plans/" + b.Binding.Namespace, Trail: trail}
			if err := chefCheckNamespace(ctx, w.host, dest, tip); err != nil {
				return chefPrepared{}, asRefusal(err)
			}
			return prepared, nil
		}
		return chefRun(r, signed, e, now)
	})
}

// The plans journal's folder in the owner account, as initProjectPublishJournal names it.
func plansJournalDir(host initHost, plans initCheckout) string {
	key := sha256Hex(fmt.Sprintf("%s\x00%d\x00%d", plans.Root, plans.Device, plans.Inode))
	return filepath.Join(host.Grants, "plans-commits", key)
}

func sha256Hex(s string) string { return contentDigest([]byte(s)) }

func runPlansCLI(args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: jstack plans {where,write,adopt,cutover} ...")
		return 2
	}
	if args[0] == "where" {
		return runPlansWhere(args[1:])
	}
	verb := "plans " + args[0]
	var op, signedFile, owner, commit, step, revision string
	asJSON := false
	rest := args[1:]
	for i := 0; i < len(rest); i++ {
		flag := rest[i]
		take := func() string {
			if i+1 >= len(rest) {
				return ""
			}
			i++
			return rest[i]
		}
		switch flag {
		case "--operation":
			op = take()
		case "--signed":
			signedFile = take()
		case "--owner":
			owner = take()
		case "--step":
			step = take()
		case "--source-revision":
			revision = take()
		case "--json":
			asJSON = true
		default:
			if args[0] == "adopt" && commit == "" && !strings.HasPrefix(flag, "-") {
				commit = flag
				continue
			}
			fmt.Fprintf(os.Stderr, "jstack %s: unknown argument %s\n", verb, flag)
			return 2
		}
	}
	usage := map[string]string{
		"write":   "usage: jstack plans write --signed FILE|- [--json]",
		"adopt":   "usage: jstack plans adopt COMMIT --operation ID (--owner ACCOUNT | --signed FILE|-) [--json]",
		"cutover": "usage: jstack plans cutover --step copy|fence|live --source-revision SHA --operation ID (--owner ACCOUNT | --signed FILE|-) [--json]",
	}[args[0]]
	if usage == "" || (signedFile == "" && (owner == "" || op == "" || args[0] == "write")) {
		fmt.Fprintln(os.Stderr, "usage: jstack plans {where,write,adopt,cutover} ...\n"+usage)
		return 2
	}
	host, err := initInstalled()
	if err != nil {
		return plansAnswer(verb, asJSON, opReply{}, err)
	}
	cwd, err := os.Getwd()
	if err != nil {
		return plansAnswer(verb, asJSON, opReply{}, err)
	}
	code, err := initIdentity(cwd)
	if err != nil || code.Worktree != code.Root {
		return plansAnswer(verb, asJSON, opReply{}, refuse("not-main-checkout", "Run jstack "+verb+" in the kitchen's main checkout", "cd to the main checkout, not a station."))
	}
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Minute)
	defer stop()
	w := plansWriter{place: chefPlace{ctx, code, filepath.Dir(host.Grants)}, host: host, apply: installedPlansApply(host)}
	now := time.Now()
	var signed []byte
	if signedFile != "" {
		signed, err = readSigned(signedFile)
	} else {
		var request any
		switch args[0] {
		case "adopt":
			request = map[string]string{"commit": commit}
		case "cutover":
			request = cutoverRequest{Step: step, SourceRevision: revision}
		}
		signed, err = chefSignHere(host, code, owner, op, verb, request, now)
	}
	if err != nil {
		return plansAnswer(verb, asJSON, opReply{}, err)
	}
	var reply opReply
	switch args[0] {
	case "write":
		reply, err = w.write(signed, now)
	case "adopt":
		reply, err = w.adopt(signed, now)
	case "cutover":
		reply, err = w.cutover(signed, now)
	}
	return plansAnswer(verb, asJSON, reply, err)
}

func readSigned(file string) ([]byte, error) {
	if file == "-" {
		return io.ReadAll(io.LimitReader(os.Stdin, 8<<20))
	}
	return os.ReadFile(file)
}

// Signs one envelope for verb with the chef's key from the Keychain, for the kitchen of code, showing the chef what it
// signs first.
func chefSignHere(host initHost, code initCheckout, account, op, verb string, request any, now time.Time) ([]byte, error) {
	b, err := bindingRead(code)
	if err != nil || b == nil {
		return nil, refuse("not-a-kitchen", code.Root+" has no readable binding", "Sign one with jstack binding sign.")
	}
	body, err := json.Marshal(request)
	if err != nil {
		return nil, err
	}
	e := chefEnvelopeSigned{Operation: op, Destination: b.Binding.Kitchen, Verb: verb, Request: body, Time: now.Unix()}
	shown, _ := json.MarshalIndent(e, "", "  ")
	fmt.Fprintf(os.Stderr, "Sign for %s:\n%s\n", code.Root, shown)
	pubHex, err := os.ReadFile(filepath.Join(code.Common, "jstack", "owner.pub"))
	if err != nil {
		return nil, err
	}
	pub, err := hex.DecodeString(strings.TrimSpace(string(pubHex)))
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return nil, refuse("no-owner-key", "This checkout's owner.pub is not an Ed25519 key", "Provision the chef's key with jstack dash key.")
	}
	return chefSign(e, func(payload []byte) ([]byte, error) { return host.ownerSign(account, pub, payload) })
}

// Prints the CLI envelope for a chef operation's reply and returns its exit code.
func plansAnswer(verb string, asJSON bool, reply opReply, err error) int {
	var problems []problem
	exit := 0
	var r refusal
	switch {
	case err != nil && asRefusalAs(err, &r):
		exit, problems = 3, []problem{{r.Code, r.Message, r.Fix}}
	case err != nil:
		exit, problems = 2, []problem{{"could-not-run", err.Error(), "Fix what the message names, then repeat the same command with the same operation ID."}}
	case reply.Status == "refused":
		exit, problems = 3, []problem{{reply.Code, reply.Reason, reply.Next}}
	case reply.Status == "open":
		exit, problems = 2, []problem{{"open", "The operation is still being carried by another process", "Repeat the same command."}}
	}
	env := respond(verb, exit, reply, problems, nil)
	if asJSON {
		writeJSON(env, "  ")
	} else if exit == 0 {
		fmt.Printf("%s %s: %s\n", verb, reply.ID, reply.Status)
	} else {
		fmt.Fprintf(os.Stderr, "jstack %s: %s: %s\nNext: %s\n", verb, problems[0].Code, problems[0].Message, problems[0].Fix)
	}
	return exit
}

func asRefusalAs(err error, r *refusal) bool {
	if x, ok := asRefusal(err).(refusal); ok {
		*r = x
		return true
	}
	return false
}
