package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type projectPublishScope struct {
	Code, Plans, Project, PlanningRef, IntegrationRef                    string
	Revision, Requirement, GrantDigest, RequirementDigest, CheckRevision string
}

type projectPublishAdmission struct {
	Scope       projectPublishScope
	Destination struct {
		State       string
		Destination struct{ Kind, Root, Common, Device, Inode, Ref string }
	}
}

type projectPublishRecord struct {
	Path    string `json:"path"`
	Text    string `json:"text"`
	Subject string `json:"subject"`
	Card    string `json:"card"`
}
type projectPublication struct {
	Card    string `json:"card"`
	Menu    string `json:"menu"`
	Created bool   `json:"created"`
}

type projectPublisher struct {
	host    initHost
	project string
	routes  string
}

func (p projectPublisher) run(ctx context.Context, verb string, in io.Reader, out any, args ...string) error {
	if verb != "publish-input" && verb != "orders-yaml" {
		args = append([]string{p.project, p.routes}, args...)
	}
	cmd, err := installedProjectCommand(ctx, p.host, append([]string{verb}, args...)...)
	if err != nil {
		return err
	}
	cmd.Stdin = in
	data, err := cmd.Output()
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && len(exit.Stderr) != 0 {
			return errors.New(strings.TrimSpace(string(exit.Stderr)))
		}
		return err
	}
	return json.Unmarshal(data, out)
}

func (p projectPublisher) publish(ctx context.Context, code initCheckout, input *os.File, output io.Writer) error {
	var proposal json.RawMessage
	if err := p.run(ctx, "publish-input", input, &proposal); err != nil {
		return err
	}
	inventory := filepath.Dir(p.host.Grants)
	var admitted projectPublishAdmission
	if err := p.run(ctx, "publish-admit", nil, &admitted, inventory); err != nil {
		return err
	}
	scope := admitted.Scope
	destination := admitted.Destination.Destination
	if scope.Code != code.Root || scope.Project != p.project || !initInstallationID.MatchString(scope.GrantDigest) || !initInstallationID.MatchString(scope.RequirementDigest) ||
		admitted.Destination.State != "protected" || destination.Kind != "plans" || destination.Root != scope.Plans {
		return errors.New("publish requires a signed project and a registered protected plans destination")
	}
	plans, err := initIdentity(scope.Plans)
	if err != nil || plans.Root != scope.Plans || plans.Worktree != plans.Root || destination.Common != plans.Common ||
		destination.Device != fmt.Sprint(plans.Device) || destination.Inode != fmt.Sprint(plans.Inode) {
		return errors.New("the protected plans checkout identity changed")
	}
	lock, err := initCheckoutLock(plans, syscall.LOCK_EX|syscall.LOCK_NB)
	if err != nil {
		return fmt.Errorf("an installed plans publication is active or refused: %w", err)
	}
	defer lock.Close()
	if err := initCheckLandingCheckoutBranch(ctx, plans, destination.Ref); err != nil {
		return err
	}

	pin := func(ref string) (initCodeRefPin, error) {
		if !strings.HasPrefix(ref, "refs/heads/") || initLandingRefGit(ctx, code, "check-ref-format", ref).Run() != nil {
			return initCodeRefPin{}, fmt.Errorf("invalid signed code ref %q", ref)
		}
		out, err := initLandingRefRead(ctx, code, "show-ref", "--verify", "--hash", "--", ref)
		return initCodeRefPin{Ref: ref, SHA: strings.TrimSpace(out)}, err
	}
	planning, err := pin(scope.PlanningRef)
	if err != nil {
		return err
	}
	integration, err := pin(scope.IntegrationRef)
	if err != nil {
		return err
	}
	return initWithCodeRefsLocked(ctx, code, initCodeRefPins{Planning: planning, Integration: integration}, func(hold initCodeRefHold) error {
		var current projectPublishAdmission
		if err := p.run(ctx, "publish-admit", nil, &current, inventory); err != nil {
			return err
		}
		if current != admitted {
			return errors.New("the admitted project changed before publication")
		}
		if actual, err := initIdentity(scope.Plans); err != nil || actual != plans {
			return errors.New("the protected plans checkout changed before publication")
		}
		// A live kitchen publishes through the one Plans writer: one call, one commit of the card and its menu, with
		// its operation record and events. The writer's foreign-commit guard applies once the chef has bound the
		// kitchen at all: from then the first trusted tip comes from jstack plans adopt or the cutover's own commit.
		// An unbound kitchen keeps the settled publish route as it was, building on whatever tip it finds.
		state, err := bindingStateAt(code.Common)
		if err != nil {
			return err
		}
		if state == bindingLive {
			return p.writeBound(ctx, code, plans, destination.Ref, scope, proposal, output, time.Now())
		}
		guarded := state != "" && state != bindingRevoked
		return p.write(ctx, plans, destination.Ref, scope, proposal, hold, output, guarded)
	})
}

// The plans checkout's publication journal, with any unconfirmed commit finished or undone first, so every Plans
// writer call starts from a confirmed branch tip.
func initOpenProjectPublishJournal(ctx context.Context, host initHost, plans initCheckout, ref string) (*os.Root, error) {
	journal, err := initProjectPublishJournal(host, plans)
	if err != nil {
		return nil, err
	}
	pending, err := initReadSmall(journal, initLandingRefsPending)
	if err == nil {
		var previous initLandingRefsIntent
		if json.Unmarshal(pending, &previous) != nil || previous.Checkout != plans || previous.Request.IntegrationRef != ref {
			err = errors.New("unconfirmed plans publication has a different protected destination")
		} else {
			err = initRecoverProjectPublication(ctx, plans, journal, previous.Request)
		}
	} else if errors.Is(err, os.ErrNotExist) {
		err = nil
	}
	if err != nil {
		journal.Close()
		return nil, err
	}
	return journal, nil
}

func (p projectPublisher) write(ctx context.Context, plans initCheckout, ref string, scope projectPublishScope, proposal json.RawMessage, hold initCodeRefHold, output io.Writer, guarded bool) error {
	journal, err := initOpenProjectPublishJournal(ctx, p.host, plans, ref)
	if err != nil {
		return err
	}
	defer journal.Close()

	created := false
	for records := 0; records <= 2; records++ {
		tip, err := initLandingRefRead(ctx, plans, "show-ref", "--verify", "--hash", "--", ref)
		if err != nil {
			return err
		}
		base := strings.TrimSpace(tip)
		if guarded {
			if err := initPlansWriterCheck(ctx, journal, plans, ref, base); err != nil {
				return err
			}
		}
		prepared, err := p.plan(ctx, scope, proposal, base)
		if err != nil {
			return err
		}
		if prepared.Next.Record == nil {
			prepared.Next.Created = created
			return json.NewEncoder(output).Encode(prepared.Next.projectPublication)
		}
		if records == 2 {
			return errors.New("the prepared publication did not finish after its card and menu")
		}
		if err := p.commit(ctx, plans, ref, base, scope, *prepared.Next.Record, journal, hold); err != nil {
			return err
		}
		created = created || prepared.Next.Created
	}
	return errors.New("the prepared publication did not complete")
}

// What publish-plan answers at a base: the publication, and the next record to commit, with `then`, the menu of a
// card it creates, for a writer that commits both at once.
type projectPublishPlan struct {
	Scope projectPublishScope
	Next  struct {
		projectPublication
		Record *projectPublishRecord
		Then   *projectPublishRecord
	}
}

func (p projectPublisher) plan(ctx context.Context, scope projectPublishScope, proposal json.RawMessage, base string) (projectPublishPlan, error) {
	var prepared projectPublishPlan
	if err := p.run(ctx, "publish-plan", bytes.NewReader(proposal), &prepared, base); err != nil {
		return prepared, err
	}
	if prepared.Scope != scope {
		return prepared, errors.New("the admitted project changed while preparing publication")
	}
	return prepared, nil
}

// A live kitchen's publication: one Plans writer call, under the plans lock the caller holds, that commits the card
// and its menu at once, with its operation record, its writer tip and a card or menu event for each. Its operation ID
// follows from the tip and the proposal, so a repeat at the same tip answers the first receipt.
func (p projectPublisher) writeBound(ctx context.Context, code, plans initCheckout, ref string, scope projectPublishScope, proposal json.RawMessage, output io.Writer, now time.Time) error {
	b, err := bindingRead(code)
	if err != nil || b == nil {
		return errors.Join(errors.New("the kitchen's binding is unreadable"), err)
	}
	if b.Binding.PlansRoot != plans.Root || b.Binding.PlansBranch != ref {
		return errors.New("the bound plans are not the publication's protected plans destination")
	}
	journal, err := initOpenProjectPublishJournal(ctx, p.host, plans, ref)
	if err != nil {
		return err
	}
	defer journal.Close()
	w := plansWriter{place: chefPlace{ctx, code, filepath.Dir(p.host.Grants), p.host}, host: p.host, apply: installedPlansApply(p.host)}
	log, err := eventLockOpen(code)
	if err != nil {
		return err
	}
	err = w.recoverStranded(b, plans, journal, log, now)
	log.Close()
	if err != nil {
		return err
	}
	tip, err := initLandingRefRead(ctx, plans, "show-ref", "--verify", "--hash", "--", ref)
	if err != nil {
		return err
	}
	tip = strings.TrimSpace(tip)
	// A foreign tip is refused before any operation is recorded, so the same publication runs once the chef adopts it.
	if err := initPlansWriterCheck(ctx, journal, plans, ref, tip); err != nil {
		return err
	}
	first, err := p.plan(ctx, scope, proposal, tip)
	if err != nil || first.Next.Record == nil {
		if err == nil {
			err = json.NewEncoder(output).Encode(first.Next.projectPublication)
		}
		return err
	}
	sum := sha256.Sum256([]byte(tip + "\x00" + string(proposal)))
	e := chefEnvelopeSigned{Operation: "publish-" + hex.EncodeToString(sum[:16]), Destination: b.Binding.Kitchen, Verb: "plans publish", Request: proposal, Time: now.Unix()}
	// The authority is the installed admission this call was checked under, with the envelope a recovery reads back.
	authority, err := json.Marshal(map[string]any{"envelope": e, "admission": scope})
	if err != nil {
		return err
	}
	route := w.publishRoute(b, plans, journal, func(base string) ([]plansFile, error) { return p.files(ctx, plans, scope, proposal, base) })
	reply, err := chefRun(route, authority, e, now)
	if err != nil {
		return err
	}
	if reply.Status != "done" {
		return refusal{reply.Code, reply.Reason, reply.Next}
	}
	first.Next.Record, first.Next.Then = nil, nil
	return json.NewEncoder(output).Encode(first.Next.projectPublication)
}

// The records a publication writes at base, the card and its menu or the menu alone, each proved by the installed
// planner against the tree they make together, and each checked as the kitchen's orders on the tree before it.
func (p projectPublisher) files(ctx context.Context, plans initCheckout, scope projectPublishScope, proposal json.RawMessage, base string) ([]plansFile, error) {
	planned, err := p.plan(ctx, scope, proposal, base)
	if err != nil {
		return nil, err
	}
	var records []projectPublishRecord
	for _, r := range []*projectPublishRecord{planned.Next.Record, planned.Next.Then} {
		if r != nil {
			records = append(records, *r)
		}
	}
	if len(records) == 0 {
		return nil, refuse("published", "The publication is already in the plans", "Nothing to do.")
	}
	var files []plansFile
	for _, r := range records {
		kind, subject := "menu", strings.TrimSuffix(filepath.Base(r.Path), ".md")
		if r.Path == r.Card {
			kind = "card"
		}
		outcome := "changed"
		if out, _ := initLandingRefRead(ctx, plans, "ls-tree", base, "--", r.Path); out == "" {
			outcome = "created"
		}
		files = append(files, plansFile{Path: r.Path, Text: r.Text, Kind: kind, Subject: subject, Outcome: outcome})
	}
	// The Orders check admits exactly one new record against its base, as each settled commit holds one. A live
	// kitchen commits the card and its menu at once, so each record is checked as its own step on the one before:
	// the card on base, then its menu on the card. Together the steps admit exactly the card and its menu.
	parent, tree := base, ""
	for _, f := range files {
		trial, err := plansCommit(ctx, plans, parent, []plansFile{f}, "publication trial", time.Unix(1_000_000_000, 0))
		if err != nil {
			return nil, err
		}
		if tree, err = initLandingRefRead(ctx, plans, "rev-parse", trial+"^{tree}"); err != nil {
			return nil, err
		}
		tree = strings.TrimSpace(tree)
		if err := checkProjectOrders(ctx, plans, p.project, parent, tree, p.readYAML(ctx)); err != nil {
			return nil, err
		}
		parent = trial
	}
	for _, r := range records {
		data, err := json.Marshal(r)
		if err != nil {
			return nil, err
		}
		var proved struct{ Scope projectPublishScope }
		if err := p.run(ctx, "publish-prove", bytes.NewReader(data), &proved, base, tree); err != nil {
			return nil, err
		}
		if proved.Scope != scope {
			return nil, errors.New("admission changed before the publication's commit")
		}
	}
	return files, nil
}

func (p projectPublisher) commit(ctx context.Context, plans initCheckout, ref, base string, scope projectPublishScope, record projectPublishRecord, journal *os.Root, hold initCodeRefHold) error {
	tree, blob, err := prepareProjectTree(ctx, plans, base, record.Path, record.Text)
	if err != nil {
		return err
	}
	if err := checkProjectOrders(ctx, plans, p.project, base, tree, p.readYAML(ctx)); err != nil {
		return err
	}
	data, err := json.Marshal(record)
	if err != nil {
		return err
	}
	var result struct {
		Scope projectPublishScope
		Proof struct{ Blob, Message string }
	}
	if err := p.run(ctx, "publish-prove", bytes.NewReader(data), &result, base, tree); err != nil {
		return err
	}
	if result.Scope != scope || result.Proof.Blob != blob || result.Proof.Message == "" {
		return errors.New("admission or staged publication proof changed before commit")
	}
	cmd := initLandingRefGit(ctx, plans, "-c", "commit.gpgSign=false", "commit-tree", tree, "-p", base, "-F", "-")
	cmd.Stdin = strings.NewReader(result.Proof.Message)
	out, err := cmd.Output()
	if err != nil {
		return err
	}
	return initCommitProjectPublication(ctx, plans, ref, base, strings.TrimSpace(string(out)), journal, hold)
}

func initProjectPublishJournal(host initHost, plans initCheckout) (*os.Root, error) {
	key := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%d\x00%d", plans.Root, plans.Device, plans.Inode)))
	path := host.Grants
	for _, name := range []string{"plans-commits", hex.EncodeToString(key[:])} {
		parent, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		path = filepath.Join(path, name)
		err = os.Mkdir(path, 0700)
		if errors.Is(err, os.ErrExist) {
			err = nil
		}
		if err := errors.Join(err, parent.Sync(), parent.Close()); err != nil {
			return nil, err
		}
		st, err := os.Lstat(path)
		if err != nil || !st.IsDir() || !initChipolataPrivate(st, host.Owner) {
			return nil, errors.New("plans journal directory must be private")
		}
	}
	return os.OpenRoot(path)
}

func initCommitProjectPublication(ctx context.Context, plans initCheckout, ref, base, candidate string, journal *os.Root, hold initCodeRefHold) error {
	if !initCommitID.MatchString(candidate) || candidate == base || len(candidate) != len(base) {
		return errors.New("invalid prepared plans commit")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	ctx = context.WithoutCancel(ctx)
	seal := sha256.Sum256([]byte(base + "\x00" + candidate))
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return err
	}
	id := hex.EncodeToString(token[:])
	request := initLandingRefsRequest{Operation: id, IntegrationRef: ref, SealID: hex.EncodeToString(seal[:]), Base: base, Candidate: candidate}
	intent := initLandingRefsIntent{Checkout: plans, Request: request, Token: id}
	tx, err := initStartLandingRefTransaction(ctx, plans, &initLandingRefUpdate{Ref: ref, Before: base, After: candidate, Message: intent.message(), Hold: hold})
	if err != nil {
		return err
	}
	defer tx.close()
	tx.intent = intent
	if err := initCheckLandingCheckoutBranch(ctx, plans, ref); err != nil {
		return err
	}
	if _, err := initLandingCheckoutEndpoint(ctx, plans, request, base); err != nil {
		return err
	}
	digest, seen, err := initLandingRefHistory(plans, intent)
	if err != nil {
		return err
	}
	if seen {
		return errors.New("the plans operation token already exists")
	}
	intent.ReflogBefore = digest
	if err := initWriteLandingRefsIntent(journal, intent); err != nil {
		return err
	}
	if err := tx.checkout(ctx); err != nil {
		return err
	}
	if _, err := initLandingCheckoutEndpoint(ctx, plans, request, candidate); err != nil {
		return err
	}
	if err := tx.commit(); err != nil {
		return err
	}
	return initRecoverProjectPublication(ctx, plans, journal, request)
}

// Finishes or undoes one plans commit from its journal. Once it is proven applied, the writer's tip is recorded,
// durably, before the receipt exists, so an applied receipt always has its tip: the next writer call tells its own
// commits from a foreign one by the tip alone, with no receipt to chain. A stop before the receipt leaves the intent
// pending, and the next call's recovery records the tip again.
func initRecoverProjectPublication(ctx context.Context, plans initCheckout, journal *os.Root, request initLandingRefsRequest) error {
	_, err := initRecoverLandingRefsThen(ctx, plans, journal, request, func() error {
		if err := initRecordWriterTip(journal, request.IntegrationRef, request.Candidate); err != nil {
			return err
		}
		crashPoint("plans-tip")
		return nil
	})
	return err
}

// Refuses a write when the plans branch's tip is not the one the writer last recorded: someone else moved it. Every
// Plans writer call checks this under the plans lock, before it prepares a commit.
func initPlansWriterCheck(ctx context.Context, journal *os.Root, plans initCheckout, ref, tip string) error {
	recorded, err := initReadWriterTip(journal, ref)
	if err != nil || recorded == tip {
		return err
	}
	foreign := []string{tip}
	if recorded != "" {
		listed, err := initLandingRefRead(ctx, plans, "rev-list", "--max-count=10", recorded+".."+tip, "--")
		if err != nil {
			return err
		}
		if fields := strings.Fields(listed); len(fields) > 0 {
			foreign = fields
		}
	}
	return chefRefusal{"foreign-commit", "The plans branch holds commits the Plans writer did not make: " + strings.Join(foreign, ", "),
		"Move the plans branch back, or have the chef run jstack plans adopt " + tip + " in the kitchen's main checkout."}
}

const initWriterTip = "writer-tip.json"

type initPlansWriterTip struct {
	Ref    string `json:"ref"`
	Commit string `json:"commit"`
}

func initRecordWriterTip(journal *os.Root, ref, commit string) error {
	return durableWrite(journal.Name(), initWriterTip, initPlansWriterTip{ref, commit}, false)
}

// The commit the writer last recorded for ref, or "" when it has recorded none.
func initReadWriterTip(journal *os.Root, ref string) (string, error) {
	data, err := initReadSmall(journal, initWriterTip)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	var tip initPlansWriterTip
	if err == nil && (json.Unmarshal(data, &tip) != nil || !initCommitID.MatchString(tip.Commit)) {
		err = errors.New("the plans writer's recorded tip is unreadable")
	}
	if err != nil || tip.Ref != ref {
		return "", err
	}
	return tip.Commit, nil
}

// The installed front matter decoder, for checking records whole.
func (p projectPublisher) readYAML(ctx context.Context) func(string) (any, error) {
	return func(text string) (any, error) {
		data, err := json.Marshal(text)
		if err != nil {
			return nil, err
		}
		var response struct {
			Value json.RawMessage
			Error string
		}
		if err := p.run(ctx, "orders-yaml", bytes.NewReader(data), &response); err != nil {
			return nil, err
		}
		if response.Error != "" {
			return nil, ordersYAMLError(response.Error)
		}
		v, ok := ordersDecodeJSON(string(response.Value))
		if !ok {
			return nil, errors.New("installed front matter decoder returned invalid data")
		}
		return v, nil
	}
}
