package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Makes the fixture's binding live. The cutover route does not exist yet, so this signs its fence and live steps
// and writes the record as the cutover would, a test-only stand-in that bindingRead still checks envelope by envelope.
func (f *chefFixture) goLive() {
	f.t.Helper()
	b, _ := bindingRead(f.place.code)
	if b == nil {
		b = f.bind("fixture")
	}
	for i, step := range []string{"fence", "live"} {
		body, _ := json.Marshal(cutoverRequest{Step: step, SourceRevision: "0123456789abcdef0123456789abcdef01234567"})
		raw := chefTestSign(f.t, f.key, chefEnvelopeSigned{Operation: "cutover-" + step, Destination: opAccount, Verb: "plans cutover", Request: body, Time: f.now.Unix() + int64(i)})
		e, err := chefSigned(f.place.code, raw, "plans cutover", f.now)
		if err != nil {
			f.t.Fatal(err)
		}
		if b, err = bindingApply(b, e, raw); err != nil {
			f.t.Fatal(err)
		}
	}
	b.Retired = &bindingRetired{Identity: codeIdentity(f.place.code), SourceRevision: "0123456789abcdef0123456789abcdef01234567"}
	data, _ := bindingMarshal(*b)
	if err := os.WriteFile(bindingRecordPath(f.place.code.Common), data, 0600); err != nil {
		f.t.Fatal(err)
	}
	if got, err := bindingRead(f.place.code); err != nil || got.State != bindingLive {
		f.t.Fatalf("live binding read: %+v %v", got, err)
	}
}

func (f *chefFixture) config(shared string) {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.place.code.Root, "kitchen.config"), []byte("[kitchen]\nname = \"demo\"\n\n[paths.shared]\n"+shared), 0600); err != nil {
		f.t.Fatal(err)
	}
}

func TestPlansWhereLayouts(t *testing.T) {
	f := newChefFixture(t)
	code := f.place.code.Root
	f.config("trail = \".plans/trail\"   # the decision trail\nfaults = '.plans/faults.tsv'\nlog = \"work/log\"\n")
	where := func() plansWhereReport {
		t.Helper()
		r, err := plansWhere(f.place.ctx, f.place.code, f.place.account)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	r := where()
	if r.Layout != plansInRepo || r.PlansFolder != filepath.Join(code, ".plans") || r.PlansGitRoot != code || r.Namespace != "" ||
		r.Shared["trail"] != filepath.Join(code, ".plans", "trail") || r.Shared["faults"] != filepath.Join(code, ".plans", "faults.tsv") || r.Shared["log"] != filepath.Join(code, "work", "log") {
		t.Fatalf("unbound = %+v", r)
	}
	// A nested .plans repository is its own Git root.
	chefTestGit(t, "init", "-q", "--template=", filepath.Join(code, ".plans"))
	if r := where(); r.PlansGitRoot != filepath.Join(code, ".plans") {
		t.Fatalf("nested plans Git root = %s", r.PlansGitRoot)
	}
	// A pending binding is not yet bound: the old source stays the board.
	f.bind("fixture")
	if r := where(); r.Layout != plansInRepo {
		t.Fatalf("pending = %+v", r)
	}
	// A pending binding goes live through the cutover's steps.
	f.goLive()
	plans := filepath.Join(f.plans.Root, ".plans", "demo")
	r = where()
	if r.Layout != plansStandalone || r.PlansFolder != plans || r.PlansGitRoot != f.plans.Root || r.Namespace != "demo" ||
		r.Shared["trail"] != filepath.Join(plans, "trail") || r.Shared["faults"] != filepath.Join(plans, "faults.tsv") || r.Shared["log"] != filepath.Join(code, "work", "log") {
		t.Fatalf("bound = %+v", r)
	}
}

func TestPlansWhereRefusals(t *testing.T) {
	f := newChefFixture(t)
	refused := func(shared, key string) {
		t.Helper()
		f.config(shared)
		_, err := plansWhere(f.place.ctx, f.place.code, f.place.account)
		var r refusal
		if !errors.As(err, &r) || r.Code != "bad-plans-path" || !strings.Contains(r.Message, "[paths.shared] "+key+" ") || r.Fix == "" {
			t.Fatalf("%q = %v, want bad-plans-path naming %s", shared, err, key)
		}
	}
	for _, shared := range []string{
		"trail = \"/tmp/trail\"\n",
		"trail = \".plans/../trail\"\n",
		"trail = \"work/trail\"\n",
		"trail = \".plans\"\n",
		"trail = \".plans/menus/trail\"\n",
		"trail = \".plans/cutover.json\"\n",
	} {
		refused(shared, "trail")
	}
	refused("faults = \".plans/approvals\"\n", "faults")
	// A symbolic link anywhere from .plans down.
	os.MkdirAll(filepath.Join(f.place.code.Root, ".plans"), 0700)
	os.Symlink(t.TempDir(), filepath.Join(f.place.code.Root, ".plans", "linked"))
	refused("faults = \".plans/linked/faults.tsv\"\n", "faults")
	// todos under .plans/ is fine unbound, refused bound.
	f.config("todos = \".plans/todos.md\"\n")
	if _, err := plansWhere(f.place.ctx, f.place.code, f.place.account); err != nil {
		t.Fatalf("unbound todos: %v", err)
	}
	f.goLive()
	refused("todos = \".plans/todos.md\"\n", "todos")
	f.config("todos = \"todos.md\"\n")
	if r, err := plansWhere(f.place.ctx, f.place.code, f.place.account); err != nil || r.Shared["todos"] != filepath.Join(f.place.code.Root, "todos.md") {
		t.Fatalf("bound todos = %+v %v", r, err)
	}
	// A table line jstack cannot read is refused too, not skipped.
	f.config("trail = [\".plans/trail\"]\n")
	if _, err := plansWhere(f.place.ctx, f.place.code, f.place.account); err == nil {
		t.Fatal("an array trail was read")
	}
}
