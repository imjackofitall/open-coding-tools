package main

// The operation record behind every write (specifications/jstack/api-contract.md, "Every write"). A write is keyed by
// its broker-wide ID, `<destination>/<caller>/<ID>`: the kitchen's ID or `account`, the caller's role, never its key,
// and the ID the caller chose. Its record is written and made durable before any effect, and its first create is an
// exclusive one, so a request and a lookup's fence for the same key can never both win.

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// A claim not renewed for this long is dead.
const opClaimLife = 2 * time.Minute

// The owner account's destination part, for an account-wide write such as an actor grant.
const opAccount = "account"

// The identity of a code checkout's Git folder, as the full hex digest a binding records.
func codeIdentity(code initCheckout) string {
	sum := sha256.Sum256(fmt.Appendf(nil, "%s\x00%d\x00%d", code.Common, code.Device, code.Inode))
	return hex.EncodeToString(sum[:])
}

// A kitchen's ID: its namespace and its code identity. It has no slash, so a broker-wide ID splits cleanly.
func kitchenID(code initCheckout, namespace string) string {
	return namespace + "." + codeIdentity(code)[:16]
}

func operationKey(destination, caller, id string) string {
	return destination + "/" + caller + "/" + id
}

type opClaim struct {
	PID     int       `json:"pid"`
	Renewed time.Time `json:"renewed"`
}

// The process carrying an operation, as of now.
func opClaimNow(now time.Time) *opClaim { return &opClaim{os.Getpid(), now.UTC()} }

// A claim is live while its process runs and it was renewed in the last two minutes.
func (c *opClaim) live(now time.Time) bool {
	if c == nil || c.PID <= 0 || now.Sub(c.Renewed) >= opClaimLife {
		return false
	}
	err := syscall.Kill(c.PID, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

type opEffect struct {
	Step   int    `json:"step"`
	Kind   string `json:"kind"`
	Target string `json:"target"`
	Before string `json:"before,omitempty"`
	After  string `json:"after,omitempty"`
}

type opEventPlan struct {
	Step int    `json:"step"`
	Kind string `json:"kind"`
}

type opRecord struct {
	ID          string            `json:"id"`
	Caller      string            `json:"caller"`
	Destination string            `json:"destination"`
	Route       string            `json:"route"`
	Parent      string            `json:"parent,omitempty"`
	Request     json.RawMessage   `json:"request"`
	Digest      string            `json:"digest"`
	Authority   json.RawMessage   `json:"authority,omitempty"`
	Expects     map[string]string `json:"expects,omitempty"`
	Effects     []opEffect        `json:"effects,omitempty"`
	Events      []opEventPlan     `json:"events,omitempty"`
	Claim       *opClaim          `json:"claim,omitempty"`
	Receipt     json.RawMessage   `json:"receipt,omitempty"`
	Outcome     json.RawMessage   `json:"outcome,omitempty"`
}

// The digest that decides whether a repeat is the same request.
func opDigest(request []byte) string {
	sum := sha256.Sum256(request)
	return hex.EncodeToString(sum[:])
}

// A kitchen's operation records, in its main checkout's Git folder, which no station or sandbox reaches.
func opKitchenDir(code initCheckout) string {
	return filepath.Join(code.Common, "jstack", "operations")
}

// The owner account's operation records, for account-wide writes.
func opAccountDir(host initHost) string {
	return filepath.Join(filepath.Dir(host.Grants), "operations")
}

func opFile(key string) string {
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:]) + ".json"
}

// The record for key, or nil when there is none.
func opRead(dir, key string) (*opRecord, error) {
	data, err := os.ReadFile(filepath.Join(dir, opFile(key)))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var record opRecord
	if err := json.Unmarshal(data, &record); err != nil || record.ID != key {
		return nil, fmt.Errorf("operation record %s is unreadable", key)
	}
	return &record, nil
}

// Creates key's first record, or answers false when one exists. The point of no return is the link of a synced
// temporary file to the record's name, which fails if the name exists, so exactly one creator wins.
func opCreate(dir string, record opRecord) (bool, error) {
	err := durableWrite(dir, opFile(record.ID), record, true)
	if errors.Is(err, os.ErrExist) {
		return false, nil
	}
	return err == nil, err
}

// Replaces key's record with a later state of the same operation.
func opReplace(dir string, record opRecord) error {
	return durableWrite(dir, opFile(record.ID), record, false)
}

// Writes a record file as "what durable means" sets out: a temporary file in the same folder, fully synced, then
// renamed (or, for an exclusive create, linked) into place, then the folder synced.
func durableWrite(dir, name string, value any, exclusive bool) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(data)
	if err = errors.Join(err, fullSync(tmp), tmp.Close()); err != nil {
		return err
	}
	target := filepath.Join(dir, name)
	if exclusive {
		err = os.Link(tmp.Name(), target)
	} else {
		err = os.Rename(tmp.Name(), target)
	}
	if err != nil {
		return err
	}
	return syncDir(dir)
}

// F_FULLFSYNC, so the data reaches the disk and not only its cache.
func fullSync(f *os.File) error {
	if _, _, errno := syscall.Syscall(syscall.SYS_FCNTL, f.Fd(), syscall.F_FULLFSYNC, 0); errno != 0 {
		return f.Sync()
	}
	return nil
}

func syncDir(dir string) error {
	f, err := os.Open(dir)
	if err != nil {
		return err
	}
	return errors.Join(fullSync(f), f.Close())
}

// What a request finds under its key, as replay sets out.
type opFound int

const (
	opNone     opFound = iota // no record: the request runs
	opAnswered                // a receipt: answer it unchanged
	opOpen                    // no receipt, a live claim
	opRecover                 // no receipt, no live claim
	opFenced                  // a lookup fenced the key
	opConflict                // a different request digest
)

func opReplay(record *opRecord, digest string, now time.Time) opFound {
	switch {
	case record == nil:
		return opNone
	case record.Route == "fence":
		return opFenced
	case record.Digest != digest:
		return opConflict
	case record.Receipt != nil:
		return opAnswered
	case record.Claim.live(now):
		return opOpen
	default:
		return opRecover
	}
}

// Whether two JSON replies are byte for byte the same.
func opSame(a, b json.RawMessage) bool { return bytes.Equal(a, b) }
