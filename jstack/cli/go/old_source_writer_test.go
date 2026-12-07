package main

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// A kitchen in a Git checkout of its own, with an area on its in-repo board, bound in state ("" for none).
func oldSourceKitchen(t *testing.T, state string) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	chefTestGit(t, "-C", dir, "init", "-q")
	if err := os.MkdirAll(filepath.Join(dir, ".plans", "studio"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".plans", "studio", "README.md"), []byte("---\ntitle: Studio\nprefix: PS\nstatus: active\n---\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if state != "" {
		oldSourceBind(t, dir, state)
	}
	return dir
}

func oldSourceBind(t *testing.T, dir, state string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, ".git", "jstack"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".git", "jstack", "binding.json"), []byte(`{"state":"`+state+`","binding":{"kitchen":"test"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
}

// Every file under the kitchen but Git's own folder, with its bytes: what a refused route must leave as it was.
func oldSourceFiles(t *testing.T, dir string) map[string]string {
	t.Helper()
	files := map[string]string{}
	err := filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			if info != nil && info.Name() == ".git" {
				return filepath.SkipDir
			}
			return err
		}
		data, err := os.ReadFile(path)
		files[path] = string(data)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}

// Runs a verb with stdin, and returns its exit and what it wrote to stdout and stderr.
func oldSourceRun(t *testing.T, stdin string, run func() int) (int, string, string) {
	t.Helper()
	in, inW, _ := os.Pipe()
	outR, out, _ := os.Pipe()
	errR, errW, _ := os.Pipe()
	inW.WriteString(stdin)
	inW.Close()
	oldIn, oldOut, oldErr := os.Stdin, os.Stdout, os.Stderr
	os.Stdin, os.Stdout, os.Stderr = in, out, errW
	done := make(chan [2]string)
	go func() {
		o, _ := io.ReadAll(outR)
		e, _ := io.ReadAll(errR)
		done <- [2]string{string(o), string(e)}
	}()
	exit := run()
	os.Stdin, os.Stdout, os.Stderr = oldIn, oldOut, oldErr
	out.Close()
	errW.Close()
	got := <-done
	return exit, got[0], got[1]
}

func oldSourceTrail(t *testing.T, dir string) (int, string) {
	exit, _, stderr := oldSourceRun(t, "", func() int {
		return runTrail([]string{"append", filepath.Join(dir, ".plans", "trail", "order.tsv"), "--phase", "cook", "--decision", "d", "--why", "w", "--evidence", "e", "--result", "ok"})
	})
	return exit, stderr
}

func TestTrailAppendRefusedInBoundKitchen(t *testing.T) {
	for _, c := range []struct{ state, code, says string }{
		{bindingLive, "bound:", "trail_append, from jstack level 1"},
		{bindingSwitching, "cutover:", "being cut over"},
		{bindingRevoked, "revoked:", "revoked"},
	} {
		dir := oldSourceKitchen(t, c.state)
		before := oldSourceFiles(t, dir)
		exit, stderr := oldSourceTrail(t, dir)
		if exit != 3 || !strings.HasPrefix(stderr, c.code) || !strings.Contains(stderr, c.says) {
			t.Fatalf("%s: exit %d, %q", c.state, exit, stderr)
		}
		if after := oldSourceFiles(t, dir); len(after) != len(before) {
			t.Fatalf("%s: a refused trail append wrote %v", c.state, after)
		}
	}
}

func TestTrailAppendUnboundAndPendingUnchanged(t *testing.T) {
	for _, state := range []string{"", bindingPending} {
		dir := oldSourceKitchen(t, state)
		if exit, stderr := oldSourceTrail(t, dir); exit != 0 {
			t.Fatalf("%q: exit %d, %s", state, exit, stderr)
		}
	}
}

// The cutover's fence holds the old source lock alone. A writer that reaches its check meanwhile waits, and once
// the fence lets go of a switching kitchen it refuses.
func TestTrailAppendWaitsForTheFence(t *testing.T) {
	dir := oldSourceKitchen(t, "")
	if err := os.MkdirAll(filepath.Join(dir, ".git", "jstack"), 0o700); err != nil {
		t.Fatal(err)
	}
	lock, err := os.OpenFile(filepath.Join(dir, ".git", "jstack", "old-source.lock"), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatal(err)
	}
	type result struct {
		exit   int
		stderr string
	}
	done := make(chan result, 1)
	go func() {
		exit, stderr := oldSourceTrail(t, dir)
		done <- result{exit, stderr}
	}()
	select {
	case r := <-done:
		t.Fatalf("the append ran past the fence: %+v", r)
	case <-time.After(300 * time.Millisecond):
	}
	oldSourceBind(t, dir, bindingSwitching)
	syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	r := <-done
	if r.exit != 3 || !strings.HasPrefix(r.stderr, "cutover:") {
		t.Fatalf("after the fence: %+v", r)
	}
	if _, err := os.Stat(filepath.Join(dir, ".plans", "trail")); !os.IsNotExist(err) {
		t.Fatalf("the trail folder was made: %v", err)
	}
}

func TestOrdersNewRefusedInBoundKitchen(t *testing.T) {
	for _, c := range []struct{ state, code, says string }{
		{bindingLive, `"code": "bound"`, "kitchen display and from Chiperus through its tools, from jstack level 1"},
		{bindingSwitching, `"code": "cutover"`, "being cut over"},
	} {
		dir := oldSourceKitchen(t, c.state)
		before := oldSourceFiles(t, dir)
		exit, stdout, _ := oldSourceRun(t, "title: Ship it\narea: studio\nowner: Ben\n", func() int {
			return runOrders([]string{"new", "--kitchen", dir, "--json"})
		})
		if exit != 3 || !strings.Contains(stdout, c.code) || !strings.Contains(stdout, c.says) {
			t.Fatalf("%s: exit %d, %s", c.state, exit, stdout)
		}
		if after := oldSourceFiles(t, dir); len(after) != len(before) {
			t.Fatalf("%s: a refused orders new wrote %v", c.state, after)
		}
	}
}

// After the cutover a bound kitchen's old board is gone: orders new names the binding, not the missing .plans/.
func TestOrdersNewNamesTheBindingWhenTheOldBoardIsGone(t *testing.T) {
	dir := oldSourceKitchen(t, bindingLive)
	if err := os.RemoveAll(filepath.Join(dir, ".plans")); err != nil {
		t.Fatal(err)
	}
	exit, stdout, _ := oldSourceRun(t, "title: Ship it\narea: studio\nowner: Ben\n", func() int {
		return runOrders([]string{"new", "--kitchen", dir, "--json"})
	})
	if exit != 3 || !strings.Contains(stdout, `"code": "bound"`) || strings.Contains(stdout, "no-plans") {
		t.Fatalf("exit %d, %s", exit, stdout)
	}
}

func TestInitLaunchRefusedInBoundKitchen(t *testing.T) {
	dir := oldSourceKitchen(t, bindingLive)
	before := oldSourceFiles(t, dir)
	refs := chefTestGit(t, "-C", dir, "for-each-ref")
	t.Chdir(dir)
	exit, _, stderr := oldSourceRun(t, "", func() int { return initLaunch([]string{"cook"}) })
	if exit != 3 || !strings.HasPrefix(stderr, "jstack launch: bound: ") || !strings.Contains(stderr, "managed launch, park, resume and reconcile, from jstack level 2") {
		t.Fatalf("exit %d, %q", exit, stderr)
	}
	if after := oldSourceFiles(t, dir); len(after) != len(before) || chefTestGit(t, "-C", dir, "for-each-ref") != refs {
		t.Fatalf("a refused launch wrote %v", after)
	}
}

// A nested .plans repository, ignored by the code repo, is the code checkout's board: its trail answers to the code
// checkout's binding and old source lock, not the nested repository's.
func TestTrailAppendNestedPlansWaitsForTheCodeFence(t *testing.T) {
	dir := oldSourceKitchen(t, "")
	if err := os.WriteFile(filepath.Join(dir, ".gitignore"), []byte(".plans/\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	chefTestGit(t, "-C", filepath.Join(dir, ".plans"), "init", "-q")
	trail := filepath.Join(dir, ".plans", "trail", "order.tsv")
	if exit, stderr := oldSourceTrail(t, dir); exit != 0 {
		t.Fatalf("before the fence: exit %d, %s", exit, stderr)
	}
	before, _ := os.ReadFile(trail)
	if err := os.MkdirAll(filepath.Join(dir, ".git", "jstack"), 0o700); err != nil {
		t.Fatal(err)
	}
	lock, err := os.OpenFile(filepath.Join(dir, ".git", "jstack", "old-source.lock"), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatal(err)
	}
	done := make(chan [2]any, 1)
	go func() {
		exit, stderr := oldSourceTrail(t, dir)
		done <- [2]any{exit, stderr}
	}()
	select {
	case r := <-done:
		t.Fatalf("the append ran past the fence: %v", r)
	case <-time.After(300 * time.Millisecond):
	}
	oldSourceBind(t, dir, bindingSwitching)
	syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	r := <-done
	if r[0] != 3 || !strings.HasPrefix(r[1].(string), "cutover:") {
		t.Fatalf("after the fence: %v", r)
	}
	if after, _ := os.ReadFile(trail); string(after) != string(before) {
		t.Fatalf("the fenced append wrote the trail:\n%s", after)
	}
}
