package main

// A kitchen's event log (specifications/jstack/architecture.md, "The event log"). It lives in the main checkout's
// `.git/jstack/events/`: `log.jsonl`, one JSON event per line, and `epoch`, the ID of the log's current epoch. Only
// the broker appends, under the event log lock, `.git/jstack/events.lock`. An event is known by its epoch and
// sequence number, and across resets by its operation and step.
//
// This file is the log's core: the lock, the append and the read. The pending marker, its drain, the epoch reset and
// the wake notice go on top of it, in event_marker.go.

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// One event, with the fields Chiperus's contract sets out (specifications/chiperus/api-contract.md, "Events").
type event struct {
	Seq       uint64 `json:"seq"`
	Epoch     string `json:"epoch"`
	Time      string `json:"time"`
	Operation string `json:"operation"`
	Kind      string `json:"kind"`
	Subject   string `json:"subject"`
	Outcome   string `json:"outcome"`
	Record    string `json:"record"`
	Step      int    `json:"step"`
	Closes    string `json:"closes"`
	Final     bool   `json:"final"`
}

// The log, held under its lock: its folder, its epoch and the last sequence number in it.
type eventLog struct {
	Dir   string
	Epoch string
	Seq   uint64
	lock  *os.File
	// The wake notice's path, set by eventDrain; empty when the kitchen has no binding.
	Notice string
}

func eventDir(code initCheckout) string { return filepath.Join(code.Common, "jstack", "events") }

func eventLockFile(code initCheckout, how int) (*os.File, error) {
	dir := filepath.Join(code.Common, "jstack")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "events.lock"), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	// A kernel lock, so a stopped holder never leaves it held.
	if err := syscall.Flock(int(lock.Fd()), how); err != nil {
		lock.Close()
		return nil, err
	}
	return lock, nil
}

// Takes the kitchen's event log lock and opens its log: the epoch, created on first use, and the last sequence
// number, after dropping a last line that was only partly written.
func eventLockOpen(code initCheckout) (*eventLog, error) {
	lock, err := eventLockFile(code, syscall.LOCK_EX)
	if err != nil {
		return nil, err
	}
	log := &eventLog{Dir: eventDir(code), lock: lock}
	if err := log.open(); err != nil {
		lock.Close()
		return nil, err
	}
	// The pending marker's drain, so every holder of the lock appends a committed effect's events first.
	if err := eventDrain(log, code); err != nil {
		lock.Close()
		return nil, err
	}
	return log, nil
}

func (l *eventLog) Close() error { return l.lock.Close() }

func (l *eventLog) open() error {
	if err := os.MkdirAll(l.Dir, 0700); err != nil {
		return err
	}
	epoch, err := eventReadEpoch(l.Dir)
	if errors.Is(err, os.ErrNotExist) {
		var id [16]byte
		if _, err := rand.Read(id[:]); err != nil {
			return err
		}
		epoch = hex.EncodeToString(id[:])
		if err := eventWriteEpoch(l.Dir, epoch); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	l.Epoch = epoch
	f, err := os.OpenFile(filepath.Join(l.Dir, "log.jsonl"), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	last, end, err := eventTail(f)
	if err != nil {
		return err
	}
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if end != info.Size() {
		if err := errors.Join(f.Truncate(end), fullSync(f)); err != nil {
			return err
		}
	}
	if last != nil {
		var e event
		if err := json.Unmarshal(last, &e); err != nil || e.Epoch != l.Epoch {
			return errors.New("the event log's last line is not an event of its epoch")
		}
		l.Seq = e.Seq
	}
	return nil
}

// Replaces the log's epoch ID, as a reset does.
func eventWriteEpoch(dir, epoch string) error {
	return durableWrite(dir, "epoch", epoch, false)
}

func eventReadEpoch(dir string) (string, error) {
	data, err := os.ReadFile(filepath.Join(dir, "epoch"))
	if err != nil {
		return "", err
	}
	var epoch string
	if json.Unmarshal(data, &epoch) != nil || len(epoch) != 32 {
		return "", errors.New("the event log's epoch is unreadable")
	}
	return epoch, nil
}

// The log's last whole line and the offset just after it, so a partial line after it can be dropped.
func eventTail(f *os.File) ([]byte, int64, error) {
	info, err := f.Stat()
	if err != nil {
		return nil, 0, err
	}
	size := info.Size()
	var buf []byte
	for chunk := int64(4096); ; chunk *= 2 {
		start := max(size-chunk, 0)
		buf = make([]byte, size-start)
		if _, err := f.ReadAt(buf, start); err != nil && err != io.EOF {
			return nil, 0, err
		}
		end := bytes.LastIndexByte(buf, '\n')
		if end < 0 && start == 0 {
			return nil, 0, nil
		}
		if end >= 0 {
			from := bytes.LastIndexByte(buf[:end], '\n')
			if from >= 0 || start == 0 {
				return buf[from+1 : end], start + int64(end) + 1, nil
			}
		}
	}
}

// Appends events, each with the next sequence number and the log's epoch, and syncs the log. The caller holds the
// lock and sets every other field, the time included.
func eventAppendLocked(l *eventLog, events []event) error {
	f, err := os.OpenFile(filepath.Join(l.Dir, "log.jsonl"), os.O_WRONLY|os.O_APPEND|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	var lines bytes.Buffer
	seq := l.Seq
	for _, e := range events {
		seq++
		e.Seq, e.Epoch = seq, l.Epoch
		line, err := json.Marshal(e)
		if err != nil {
			f.Close()
			return err
		}
		lines.Write(line)
		lines.WriteByte('\n')
	}
	_, err = f.Write(lines.Bytes())
	if err = errors.Join(err, fullSync(f), f.Close()); err != nil {
		return err
	}
	l.Seq = seq
	eventNoticeWrite(l)
	return nil
}

// The log's place now, under a shared lock: its epoch and last sequence number. Empty before the log has its first
// epoch.
func eventPlace(code initCheckout) (string, uint64, error) {
	lock, err := eventLockFile(code, syscall.LOCK_SH)
	if err != nil {
		return "", 0, err
	}
	defer lock.Close()
	dir := eventDir(code)
	epoch, err := eventReadEpoch(dir)
	if errors.Is(err, os.ErrNotExist) {
		return "", 0, nil
	}
	if err != nil {
		return "", 0, err
	}
	f, err := os.Open(filepath.Join(dir, "log.jsonl"))
	if errors.Is(err, os.ErrNotExist) {
		return epoch, 0, nil
	}
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	last, _, err := eventTail(f)
	if err != nil || last == nil {
		return epoch, 0, err
	}
	var e event
	if err := json.Unmarshal(last, &e); err != nil || e.Epoch != epoch {
		return "", 0, errors.New("the event log's last line is not an event of its epoch")
	}
	return epoch, e.Seq, nil
}

// An epoch other than the log's current one.
type eventEpochChanged struct{ Epoch string }

func (e eventEpochChanged) Error() string { return "the event log's epoch is now " + e.Epoch }

// Reads the events after `after` in `epoch`, at most limit of them, or every one when limit is 0, under a shared lock.
// An empty epoch reads the current epoch from its start. A whole line only is an event, so a line being written is
// left for the next read.
func eventRead(code initCheckout, epoch string, after uint64, limit int) (string, []event, error) {
	lock, err := eventLockFile(code, syscall.LOCK_SH)
	if err != nil {
		return "", nil, err
	}
	defer lock.Close()
	dir := eventDir(code)
	current, err := eventReadEpoch(dir)
	if errors.Is(err, os.ErrNotExist) {
		current, err = "", nil
	}
	if err != nil {
		return "", nil, err
	}
	if epoch != "" && epoch != current {
		return current, nil, eventEpochChanged{current}
	}
	f, err := os.Open(filepath.Join(dir, "log.jsonl"))
	if errors.Is(err, os.ErrNotExist) {
		return current, nil, nil
	}
	if err != nil {
		return "", nil, err
	}
	defer f.Close()
	var events []event
	lines := bufio.NewReader(f)
	for limit == 0 || len(events) < limit {
		line, err := lines.ReadString('\n')
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", nil, err
		}
		var e event
		if err := json.Unmarshal([]byte(strings.TrimSuffix(line, "\n")), &e); err != nil || e.Epoch != current {
			return "", nil, errors.New("the event log holds a line that is not an event of its epoch")
		}
		if e.Seq > after {
			events = append(events, e)
		}
	}
	return current, events, nil
}
