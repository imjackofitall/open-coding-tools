package main

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const initManagedDispositionPrefix = "review-"

// Durable records attest their predecessor, so there is no separate head write
// that could expose a superseded pass after a crash. Hold the checkout lock.
func initReadManagedDispositionTip(path string, owner uint32, sealed initManagedCandidate) (initManagedDisposition, error) {
	var empty initManagedDisposition
	root, err := os.OpenRoot(path)
	if err != nil {
		return empty, err
	}
	defer root.Close()
	dir, err := root.Open(".")
	if err != nil {
		return empty, err
	}
	defer dir.Close()
	type edge struct {
		previous, verdict string
		actor             initManagedActor
	}
	var records map[string]edge
	for {
		entries, err := dir.ReadDir(32)
		if err != nil && !errors.Is(err, io.EOF) {
			return empty, err
		}
		for _, entry := range entries {
			name := entry.Name()
			id, ok := strings.CutPrefix(name, initManagedDispositionPrefix)
			if !ok {
				continue
			}
			if !initInstallationID.MatchString(id) {
				return empty, errors.New("invalid protected review history")
			}
			info, err := entry.Info()
			if err != nil || !info.IsDir() || !initChipolataPrivate(info, owner) {
				return empty, errors.New("retained review directory is not private")
			}
			record, err := initReadManagedDisposition(root, name, id, owner, sealed)
			if err != nil {
				return empty, err
			}
			if records == nil {
				records = make(map[string]edge)
			}
			d := record.Signed.Decision
			records[id] = edge{d.Supersedes, d.Verdict, record.Actor}
		}
		if errors.Is(err, io.EOF) {
			break
		}
	}
	if len(records) == 0 {
		return empty, nil
	}
	children := make(map[string]string, len(records))
	for id, record := range records {
		previous := record.previous
		prior, found := records[previous]
		if _, duplicate := children[previous]; duplicate || (previous != "" && !found) ||
			(record.verdict == "withdrawn" && (!found || record.actor != prior.actor)) {
			return empty, errors.New("retained review history is conflicting or incomplete")
		}
		children[previous] = id
	}
	id := ""
	for range records {
		id = children[id]
		if id == "" {
			return empty, errors.New("retained review history is disconnected")
		}
	}
	return initReadManagedDisposition(root, initManagedDispositionPrefix+id, id, owner, sealed)
}

func initReadManagedDisposition(root *os.Root, name, id string, owner uint32, sealed initManagedCandidate) (initManagedDisposition, error) {
	var record initManagedDisposition
	f, err := initChipolataEvidenceFile(root, filepath.Join(name, "decision.json"), owner)
	if err != nil {
		return record, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, (256<<10)+1))
	if err != nil || len(data) > 256<<10 || initChipolataJSON(data, &record) != nil {
		return record, errors.New("retained review decision is malformed")
	}
	d := record.Signed.Decision
	if record.ID != id || record.Signed.id() != id ||
		!record.Actor.valid() || record.Actor.KeyID != d.ReviewerKey || d.Candidate != sealed.ID || d.CheckRevision != sealed.Request.CheckRevision {
		return record, errors.New("retained review decision does not match its candidate or identity")
	}
	return record, nil
}

func initManagedDispositionAdvances(tip, proposed initManagedDisposition) (bool, error) {
	if tip.ID == proposed.ID {
		return false, nil
	}
	d := proposed.Signed.Decision
	if d.Supersedes != tip.ID {
		return false, errors.New("review must supersede the current disposition; a replay cannot reinstate an older verdict")
	}
	if d.Verdict == "withdrawn" && (tip.ID == "" || tip.Actor != proposed.Actor) {
		return false, errors.New("only the current reviewer can withdraw their decision")
	}
	return true, nil
}

// Landing and repair supply their expected current ID and verdict under the
// checkout lock. Revocation never falls back to a historical record.
func initCurrentManagedDisposition(ctx context.Context, c initCheckout, host initHost, sealed initManagedCandidate,
	id, verdict string, current func(context.Context) (initManagedReviewState, error),
) (initManagedDisposition, error) {
	var empty initManagedDisposition
	path, err := initManagedCandidateCheckPath(host, sealed.ID)
	if err != nil {
		return empty, err
	}
	tip, err := initReadManagedDispositionTip(path, host.Owner, sealed)
	if err != nil {
		return empty, err
	}
	if !initInstallationID.MatchString(id) || tip.ID != id || tip.Signed.Decision.Verdict != verdict {
		return empty, errors.New("the requested disposition is not current for this candidate and verdict")
	}
	verified, err := initValidateManagedDisposition(ctx, c, host, sealed, tip.Signed, current)
	if err != nil {
		return empty, err
	}
	if verified.ID != tip.ID || verified.Actor != tip.Actor {
		return empty, errors.New("current review identity no longer matches its authenticated record")
	}
	return verified, nil
}
