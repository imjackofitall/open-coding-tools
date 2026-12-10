package main

// Level 2's kitchen records (specifications/jstack/architecture.md, "Locks", "Allocations", "Path reservations" and
// "Station recovery"): the switch, launches, stations, path reservations, admissions and finalise decisions, one file
// each in the main checkout's .git/jstack/, which no station or sandbox reaches. Only the broker writes them, each as
// "what durable means" sets out, and the ones that change what a reader of the event log sees pass under the event log
// lock with their events.

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"
)

// The level this broker provides. A fixture kitchen sets another for that level's own test, as its home's
// fixture-level says.
var jstackLevel = 3

func cookRecords(code initCheckout) string { return filepath.Join(code.Common, "jstack") }

// The cook slots lock: the kitchen's live cooks and reservations, the switch, every revocation, every finalise
// decision and every admission the switch governs. It comes first in the architecture's lock order.
func cookSlotsLock(code initCheckout) (func(), error) {
	dir := cookRecords(code)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(dir, "cook-slots.lock"), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		f.Close()
		return nil, err
	}
	return func() { f.Close() }, nil
}

// Reads one record, answering false when there is none.
func recordRead(file string, out any) (bool, error) {
	data, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, json.Unmarshal(data, out)
}

// Writes one record durably and, when it has events, passes its point of no return under the event log lock: the
// pending marker, the rename, the events, then the marker's removal. step names the effect within op.
func recordCommit(code initCheckout, op string, step int, file string, value any, events ...event) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		return err
	}
	if len(events) == 0 {
		return chefWriteFile(file, data)
	}
	log, err := eventLockOpen(code)
	if err != nil {
		return err
	}
	defer log.Close()
	return eventPass(log, eventMarker{Operation: op, Step: step, Time: time.Now().UTC().Format(time.RFC3339),
		Evidence: eventEvidence{Kind: "file", Target: file, After: contentDigest(data)}, Events: events}, func() error { return chefWriteFile(file, data) })
}

// Appends events that record no file, such as a lease check's scope request, under the event log lock.
func recordEvents(code initCheckout, op string, step int, events ...event) error {
	log, err := eventLockOpen(code)
	if err != nil {
		return err
	}
	defer log.Close()
	now := time.Now().UTC().Format(time.RFC3339)
	_, logged, err := eventReadLocked(log)
	if err != nil {
		return err
	}
	var missing []event
	for _, e := range events {
		e.Operation, e.Step, e.Time = op, step, now
		if !eventHolds(logged, e) {
			missing = append(missing, e)
		}
	}
	return eventAppendLocked(log, missing)
}

// The chef's kitchen switch. A kitchen with no switch record is off: nothing is admitted until the chef switches it on.
type kitchenSwitch struct {
	State     string          `json:"state"`
	Since     string          `json:"since"`
	Operation string          `json:"operation"`
	Signed    json.RawMessage `json:"signed"`
}

func switchFile(code initCheckout) string { return filepath.Join(cookRecords(code), "switch.json") }

// The switch as its record holds it, checked against the chef's key: its signed envelope must be the chef's kitchen
// on or off naming this state, or the cutover's live step, which writes the first record, off.
func switchRead(code initCheckout) (kitchenSwitch, bool, error) {
	var s kitchenSwitch
	found, err := recordRead(switchFile(code), &s)
	if !found || err != nil {
		s.State = "off"
		return s, found, err
	}
	var wire chefSignedWire
	if err := json.Unmarshal(s.Signed, &wire); err != nil {
		return s, true, errors.New("the switch record holds no signed envelope")
	}
	e, err := chefSigned(code, s.Signed, wire.Envelope.Verb, time.Unix(wire.Envelope.Time, 0))
	var req struct {
		State string `json:"state"`
	}
	if err != nil || (e.Verb != "kitchen "+s.State && !(e.Verb == "plans cutover" && s.State == "off")) ||
		(e.Verb != "plans cutover" && (json.Unmarshal(e.Request, &req) != nil || req.State != s.State)) {
		return kitchenSwitch{State: "off"}, true, fmt.Errorf("the switch record does not verify against the chef's key: %v", err)
	}
	return s, true, nil
}

// The process identity of a launch's group, as allocations sets it out.
type launchIdentity struct {
	Boot          string `json:"boot"`
	LauncherPID   int    `json:"launcher_pid"`
	LauncherStart string `json:"launcher_start"`
	PGID          int    `json:"pgid"`
	WatcherStart  string `json:"watcher_start"`
}

type stationDirIdentity struct {
	Device uint64 `json:"device"`
	Inode  uint64 `json:"inode"`
}

type stationRepoIdentity struct {
	Worktree stationDirIdentity `json:"worktree"`
	Git      stationDirIdentity `json:"git"`
}

func stationIdentityAt(path string) (stationRepoIdentity, error) {
	var id stationRepoIdentity
	for _, part := range []struct {
		path string
		id   *stationDirIdentity
	}{{path, &id.Worktree}, {filepath.Join(path, ".git"), &id.Git}} {
		info, err := initRealGitDir(part.path)
		if err != nil {
			return stationRepoIdentity{}, err
		}
		stat := info.Sys().(*syscall.Stat_t)
		*part.id = stationDirIdentity{Device: uint64(stat.Dev), Inode: uint64(stat.Ino)}
	}
	return id, nil
}

// The check a writing cook runs, built from its check list entry at the grant's check revision.
type launchCheck struct {
	ID       string   `json:"id"`
	Run      []string `json:"run"`
	Proves   string   `json:"proves,omitempty"`
	Report   string   `json:"report,omitempty"`
	Inputs   []string `json:"inputs"`
	Source   string   `json:"source"`
	Revision string   `json:"revision"`
}

type launchBaseline struct {
	Outcome string `json:"outcome"`
	Status  int    `json:"status"`
	Output  string `json:"output"`
	At      string `json:"at"`
	Run     string `json:"run"`
}

type launchStep struct {
	State string `json:"state"`
	At    string `json:"at"`
}

type launchPark struct {
	Operation string `json:"operation"`
	Deadline  string `json:"deadline"`
}

// One launch: its allocation, what it may touch, and its state, each move written before the next step begins.
type launchRecord struct {
	Allocation string          `json:"allocation"`
	Operation  string          `json:"operation"`
	Kitchen    string          `json:"kitchen"`
	Card       string          `json:"card"`
	Version    string          `json:"version"`
	Slice      string          `json:"slice"`
	Title      string          `json:"title,omitempty"`
	Holder     string          `json:"holder"`
	Station    string          `json:"station"`
	Base       string          `json:"base"`
	Brief      string          `json:"brief"`
	Check      launchCheck     `json:"check"`
	Paths      []string        `json:"paths"`
	Actor      chefActor       `json:"actor"`
	Model      string          `json:"model"`
	State      string          `json:"state"`
	History    []launchStep    `json:"history"`
	Identity   *launchIdentity `json:"identity"`
	Chipolata  int             `json:"chipolata"`
	Baseline   *launchBaseline `json:"baseline"`
	Reason     string          `json:"reason"`
	ResumeOf   string          `json:"resume_of"`
	// A resume with merge-main: the main commit its station merges before the cook starts, which is its new base.
	Merge string `json:"merge,omitempty"`
	// The prepared writing allocation pins both directories before the pane can start.
	StationIdentity *stationRepoIdentity `json:"station_identity,omitempty"`
	// A resume's take names the allocation the board held the slice under at Version, which a failed resume between
	// them never changed: the slice's allocation on a sliced card, else the launch it resumes.
	Was   string      `json:"was"`
	Park  *launchPark `json:"park"`
	Ended string      `json:"ended"`
	Made  bool        `json:"made_station"`
	// The allocation's spend limit in US dollars, from [team] cook_spend_usd when the kitchen sets one.
	SpendLimit *float64 `json:"spend_limit_usd"`
	// Each compensation an undo made, in order: what a launch killed before its card commit gave back.
	Compensations []string `json:"compensations"`
	// A reviewing cook's launch: role review, with its candidate and the reviewer identity's public half.
	Role   string        `json:"role,omitempty"`
	Review *launchReview `json:"review,omitempty"`
	// A correction's budget key, from the failure record request_repair names. It is charged once the launch is confirmed.
	Repair string `json:"repair,omitempty"`
}

// What a reviewing allocation reviews, and the reviewer identity its launcher made for it. The private half goes only
// to the cook, on its standard input, and is retired when the allocation is proved stopped.
type launchReview struct {
	Candidate     string   `json:"candidate"`
	Base          string   `json:"base"`
	Receipt       string   `json:"receipt"`
	CheckRevision string   `json:"check_revision"`
	Slice         string   `json:"slice"`
	Lineage       []string `json:"lineage"`
	PublicKey     string   `json:"public_key"`
	Retired       string   `json:"retired,omitempty"`
	Follows       string   `json:"follows,omitempty"`
}

func launchFile(code initCheckout, allocation string) string {
	return filepath.Join(cookRecords(code), "launches", allocation+".json")
}

func launchRead(code initCheckout, allocation string) (launchRecord, bool, error) {
	var l launchRecord
	found, err := recordRead(launchFile(code, allocation), &l)
	return l, found, err
}

func launchAll(code initCheckout) ([]launchRecord, error) {
	entries, err := os.ReadDir(filepath.Join(cookRecords(code), "launches"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var all []launchRecord
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		l, _, err := launchRead(code, strings.TrimSuffix(e.Name(), ".json"))
		if err != nil {
			return nil, err
		}
		all = append(all, l)
	}
	sort.Slice(all, func(i, j int) bool { return launchSince(all[i]) < launchSince(all[j]) })
	return all, nil
}

func launchSince(l launchRecord) string {
	if len(l.History) == 0 {
		return ""
	}
	return l.History[0].At
}

// Whether a launch still holds its slot: every state until it is proved stopped or undone.
func (l launchRecord) live() bool { return l.State != "stopped" && l.State != "undone" }

// Moves a launch to state and writes it, with the move's events.
func launchMove(code initCheckout, l *launchRecord, state string, step int, events ...event) error {
	l.State = state
	l.History = append(l.History, launchStep{state, time.Now().UTC().Format(time.RFC3339Nano)})
	return recordCommit(code, l.Operation, step, launchFile(code, l.Allocation), l, events...)
}

// One station: its repository, its lease and heartbeat, and its state from the last reconcile.
type stationRecord struct {
	Slice      string   `json:"slice"`
	Card       string   `json:"card"`
	Path       string   `json:"path"`
	Base       string   `json:"base"`
	Branch     string   `json:"branch"`
	Holder     string   `json:"holder"`
	Allocation string   `json:"allocation"`
	Since      string   `json:"since"`
	Heartbeat  string   `json:"heartbeat"`
	History    []string `json:"history"`
	State      string   `json:"state"`
	Candidate  string   `json:"candidate"`
	Reason     string   `json:"reason"`
}

func stationFile(code initCheckout, slice string) string {
	return filepath.Join(cookRecords(code), "stations", slice+".json")
}

// A station as its record holds it, and as the chef's durable release or keep of its stopped allocation leaves it:
// an unresolved station released, or a dirty one parked.
func stationRead(code initCheckout, slice string) (stationRecord, bool, error) {
	var s stationRecord
	found, err := recordRead(stationFile(code, slice), &s)
	if err != nil || !found || !initAllocationID.MatchString(s.Allocation) {
		return s, found, err
	}
	file, state, reason := stationReleaseFile(code, s.Allocation), "released", "The chef released the stopped allocation."
	switch s.State {
	case "unresolved":
	case "dirty":
		file, state, reason = stationKeepFile(code, s.Allocation), "parked", "The chef kept the stopped allocation's work."
	default:
		return s, found, nil
	}
	var rec struct{ Slice, Allocation, Head, Operation string }
	settled, err := recordRead(file, &rec)
	if err != nil || !settled {
		return s, found, err
	}
	if rec.Allocation != s.Allocation || rec.Slice != slice || !initCommitID.MatchString(rec.Head) || rec.Operation == "" {
		return s, found, fmt.Errorf("%s does not name station %s's allocation and HEAD", file, slice)
	}
	s.State, s.Holder, s.Reason = state, "", reason
	return s, found, nil
}

func stationAll(code initCheckout) ([]stationRecord, error) {
	entries, err := os.ReadDir(filepath.Join(cookRecords(code), "stations"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	var all []stationRecord
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".json") {
			s, _, err := stationRead(code, strings.TrimSuffix(e.Name(), ".json"))
			if err != nil {
				return nil, err
			}
			all = append(all, s)
		}
	}
	return all, err
}

// The kitchen's path reservations, by slice.
type reservation struct {
	Card       string   `json:"card"`
	Paths      []string `json:"paths"`
	Allocation string   `json:"allocation"`
}

type reservations struct {
	Slices map[string]reservation `json:"slices"`
}

func reservationsFile(code initCheckout) string {
	return filepath.Join(cookRecords(code), "reservations.json")
}

func reservationsRead(code initCheckout) (reservations, error) {
	r := reservations{Slices: map[string]reservation{}}
	_, err := recordRead(reservationsFile(code), &r)
	if r.Slices == nil {
		r.Slices = map[string]reservation{}
	}
	return r, err
}

// Two claims overlap when one is the other or lies under it.
func pathsOverlap(a, b string) bool {
	a, b = strings.TrimSuffix(a, "/"), strings.TrimSuffix(b, "/")
	return a == b || strings.HasPrefix(a, b+"/") || strings.HasPrefix(b, a+"/")
}

// The slice that holds a path overlapping paths, other than slice itself, or "" when they are free.
func (r reservations) holder(slice string, paths []string) (string, reservation) {
	names := make([]string, 0, len(r.Slices))
	for name := range r.Slices {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if name == slice {
			continue
		}
		for _, held := range r.Slices[name].Paths {
			for _, p := range paths {
				if pathsOverlap(held, p) {
					return name, r.Slices[name]
				}
			}
		}
	}
	return "", reservation{}
}

// A card's admission: what was checked when managed work first started on it.
type admission struct {
	Card          string   `json:"card"`
	Version       string   `json:"version"`
	Slices        []string `json:"slices"`
	OwnedPaths    []string `json:"owned_paths"`
	Checks        []string `json:"checks"`
	Approval      string   `json:"approval"`
	ExecutiveChef string   `json:"executive_chef"`
}

func admissionFile(code initCheckout, card string) string {
	return filepath.Join(cookRecords(code), "admissions", card+".json")
}

// A writing cook's one finalise decision.
type finaliseDecision struct {
	Allocation    string `json:"allocation"`
	Answer        string `json:"answer"`
	Base          string `json:"base"`
	CheckRevision string `json:"check_revision"`
	Snapshot      string `json:"snapshot"`
	Reason        string `json:"reason,omitempty"`
}

func finaliseFile(code initCheckout, allocation string) string {
	return filepath.Join(cookRecords(code), "finalise", allocation+".json")
}

// Ends every live allocation once the binding is revoked: each later request on its channels is refused and its
// launcher stops its group. The caller holds the cook slots lock, under which the revocation was written.
func allocationsEnd(code initCheckout, why string) {
	if state, err := bindingStateAt(code.Common); err != nil || state != bindingRevoked {
		return
	}
	all, _ := launchAll(code)
	for _, l := range all {
		if l.live() && l.Ended == "" {
			l.Ended = why
			recordCommit(code, l.Operation, 0, launchFile(code, l.Allocation), l)
		}
	}
}
