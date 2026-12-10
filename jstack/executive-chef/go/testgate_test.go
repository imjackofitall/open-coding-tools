package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// shellSuite is a suite of the given parts, with its log in dir as the gate's own suites have.
func shellSuite(dir, name string, summary func(string), parts ...gatePart) gateSuite {
	return gateSuite{name, filepath.Join(dir, name+".log"), parts, summary}
}

// sh is a part that runs a shell script; a named part stands for one test file of a folder.
func sh(name, script string) gatePart {
	return gatePart{name, func(log string) int { return runLogged(log, "bash", "-c", script) }}
}

func TestGateReportsInListOrderWhileSuitesRunAtOnce(t *testing.T) {
	dir := t.TempDir()
	ready := filepath.Join(dir, "ready")
	// The first suite finishes only once the last has started, so it passes only when they run at once, and it
	// finishes after the second, so its line comes first only when the report keeps list order.
	suites := []gateSuite{
		shellSuite(dir, "first", nil, sh("", "for i in $(seq 100); do [ -e "+ready+" ] && sleep 0.2 && echo first done && exit 0; sleep 0.05; done; echo never started; exit 1")),
		shellSuite(dir, "second", nil, sh("", "echo second done")),
		shellSuite(dir, "third", nil, sh("", "touch "+ready+"; echo third done")),
	}
	var out bytes.Buffer
	if runSuites(suites, 3, t.TempDir(), &out) {
		t.Fatalf("a suite failed:\n%s", out.String())
	}
	want := "PASS first: first done\nPASS second: second done\nPASS third: third done\n"
	if out.String() != want {
		t.Fatalf("report:\n%s\nwant:\n%s", out.String(), want)
	}
	for _, s := range suites {
		if exists(s.log) {
			t.Errorf("%s passed but its log %s was kept", s.name, s.log)
		}
	}
}

func TestGateFailingSuiteFailsTheGateAndNamesItsLog(t *testing.T) {
	dir := t.TempDir()
	// A folder's files run as parts at once; the slow first file's output still comes first in the folder's log.
	folder := shellSuite(dir, "folder", bunSummary,
		sh("a.test.ts", "sleep 0.3; echo ' 2 pass'; echo ' 0 fail'"),
		sh("b.test.ts", "echo '(fail) b breaks'; echo ' 1 pass'; echo ' 1 fail'; exit 1"),
		sh("c.test.ts", "echo ' 4 pass'; echo ' 0 fail'"))
	suites := []gateSuite{
		shellSuite(dir, "broken", nil, sh("", "echo the cause; echo; exit 3")),
		folder,
		shellSuite(dir, "fine", nil, sh("", "echo all good")),
	}
	var out bytes.Buffer
	if !runSuites(suites, 4, t.TempDir(), &out) {
		t.Fatalf("a failing suite passed the gate:\n%s", out.String())
	}
	want := "FAIL broken (exit 3): the cause [log: " + suites[0].log + "]\n" +
		"FAIL folder (exit 1):  7 pass  1 fail  [log: " + folder.log + "]\n" +
		"PASS fine: all good\n"
	if out.String() != want {
		t.Fatalf("report:\n%s\nwant:\n%s", out.String(), want)
	}
	if log, err := os.ReadFile(suites[0].log); err != nil || string(log) != "the cause\n\n" {
		t.Fatalf("failing log %q, %v; want its whole output kept", log, err)
	}
	joined := "a.test.ts:\n 2 pass\n 0 fail\nb.test.ts:\n(fail) b breaks\n 1 pass\n 1 fail\nc.test.ts:\n 4 pass\n 0 fail\n 7 pass  1 fail \n"
	if log, err := os.ReadFile(folder.log); err != nil || string(log) != joined {
		t.Fatalf("folder log %q, %v; want %q", log, err, joined)
	}
	if parts, _ := filepath.Glob(folder.log + ".*"); len(parts) != 0 {
		t.Fatalf("part logs left behind: %v", parts)
	}
}

// counted is a part that records how many counted parts run at once, and the most it saw.
type counted struct {
	mu            sync.Mutex
	running, most int
}

func (c *counted) part() gatePart {
	step := func(by int) {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.running += by
		c.most = max(c.most, c.running)
	}
	return gatePart{run: func(log string) int {
		step(1)
		time.Sleep(50 * time.Millisecond)
		step(-1)
		return runLogged(log, "true")
	}}
}

func TestGateRunsNoMoreSuitesAtOnceThanItsJobs(t *testing.T) {
	var c counted
	dir := t.TempDir()
	suites := []gateSuite{
		shellSuite(dir, "one", nil, c.part(), c.part(), c.part()),
		shellSuite(dir, "two", nil, c.part(), c.part(), c.part()),
	}
	var out bytes.Buffer
	if runSuites(suites, 2, t.TempDir(), &out) {
		t.Fatalf("a suite failed:\n%s", out.String())
	}
	if c.most != 2 {
		t.Fatalf("at most %d parts ran at once, want 2", c.most)
	}
}

func TestTwoGatesAtOnceShareTheirJobs(t *testing.T) {
	var c counted
	slots := t.TempDir()
	var wg sync.WaitGroup
	for gate := range 2 {
		dir := t.TempDir()
		suites := []gateSuite{shellSuite(dir, "one", nil, c.part(), c.part(), c.part())}
		wg.Go(func() {
			var out bytes.Buffer
			if runSuites(suites, 2, slots, &out) {
				t.Errorf("gate %d: a suite failed:\n%s", gate, out.String())
			}
		})
	}
	wg.Wait()
	if c.most != 2 {
		t.Fatalf("two gates ran at most %d parts at once, want the 2 they share", c.most)
	}
}

func TestGateLockWaitsForItsHolder(t *testing.T) {
	lock := filepath.Join(t.TempDir(), "jstack.lock")
	release := gateLock(lock)
	got := make(chan func(), 1)
	go func() { got <- gateLock(lock) }()
	select {
	case next := <-got:
		next()
		t.Fatal("two gates held the lock at once")
	case <-time.After(200 * time.Millisecond):
	}
	release()
	select {
	case next := <-got:
		next()
	case <-time.After(5 * time.Second):
		t.Fatal("the next gate still waits after the holder let go")
	}
}

func TestGateLockIgnoresAFolderLeftByAnEndedGate(t *testing.T) {
	lock := filepath.Join(t.TempDir(), "jstack.lock")
	// An ended gate left its folder naming a process ID that a live process now has.
	must(os.MkdirAll(lock, 0755))
	must(os.WriteFile(filepath.Join(lock, "pid"), []byte(strconv.Itoa(os.Getppid())+"\n"), 0644))
	got := make(chan func(), 1)
	go func() { got <- gateLock(lock) }()
	select {
	case release := <-got:
		release()
	case <-time.After(5 * time.Second):
		t.Fatal("the gate waits on a lock no gate holds")
	}
}

// A run's private TMPDIR must not split the core count: every gate this account starts meets on the same slots.
func TestGateSlotsIgnoreTMPDIR(t *testing.T) {
	plain := accountSlots()
	private := t.TempDir()
	t.Setenv("TMPDIR", private)
	moved := accountSlots()
	if moved != plain {
		t.Fatalf("the slots moved with TMPDIR: %s, then %s", plain, moved)
	}
	if rel, err := filepath.Rel(private, moved); err == nil && !strings.HasPrefix(rel, "..") {
		t.Fatalf("the slots are under the run's private TMPDIR %s", private)
	}
}
