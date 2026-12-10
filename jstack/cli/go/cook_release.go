package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

type stationReleaseRequest struct {
	Slice      string           `json:"slice"`
	Allocation string           `json:"allocation"`
	Head       string           `json:"head"`
	Identity   *stationAdoption `json:"identity,omitempty"`
}

// Decimal strings preserve full filesystem IDs in the signed JSON envelope.
type adoptedDirectory struct {
	Device uint64 `json:"device,string"`
	Inode  uint64 `json:"inode,string"`
}

type stationAdoption struct {
	Worktree adoptedDirectory `json:"worktree"`
	Git      adoptedDirectory `json:"git"`
}

func (id stationAdoption) repoIdentity() stationRepoIdentity {
	return stationRepoIdentity{Worktree: stationDirIdentity(id.Worktree), Git: stationDirIdentity(id.Git)}
}

type stationReleaseRecord struct {
	stationReleaseRequest
	Operation string `json:"operation"`
}

func stationReleaseFile(code initCheckout, allocation string) string {
	return filepath.Join(cookRecords(code), "station-releases", allocation+".json")
}

// The release record is the commit point. Readers use it for this allocation even if the chef's reply was lost.
func (c chefPlace) releaseStation(b *bindingFile) chefRoute {
	r := c.kitchenRoute("station release", b.Binding.Kitchen)
	r.Stranded = nil
	r.NoRefusalRecord = true
	r.Result = func(rec opRecord) any {
		var req stationReleaseRequest
		json.Unmarshal(rec.Request, &req)
		return struct {
			stationReleaseRequest
			State string `json:"state"`
		}{req, "released"}
	}
	r.Prepare = func(e chefEnvelopeSigned, _ json.RawMessage, committed bool) (chefPrepared, error) {
		var req stationReleaseRequest
		if strictDecode(e.Request, &req) != nil || !initStationName.MatchString(req.Slice) ||
			!initAllocationID.MatchString(req.Allocation) || !initCommitID.MatchString(req.Head) {
			return chefPrepared{}, refuse("bad-request", "The release needs a station key, allocation ID and full HEAD commit.", "Run jstack station release with --slice, --allocation and --head.")
		}
		if !committed {
			current, err := kitchenResolve(c.ctx, c.code, c.account)
			if err != nil {
				return chefPrepared{}, err
			}
			if current.State != bindingLive {
				return chefPrepared{}, refuse("not-live", "The kitchen's binding is not live.", "Finish the kitchen's binding before releasing a station.")
			}
			if err := c.checkStationRelease(current.Binding.Kitchen, req); err != nil {
				return chefPrepared{}, err
			}
		}
		data, err := json.Marshal(stationReleaseRecord{req, operationKey(e.Destination, "chef", e.Operation)})
		if err != nil {
			return chefPrepared{}, err
		}
		return chefPrepared{
			Effects: []chefEffect{chefFileEffect(stationReleaseFile(c.code, req.Allocation), data)},
			Events:  []event{{Kind: "park", Subject: req.Slice, Outcome: "released", Record: "station-releases/" + req.Allocation, Final: true}},
		}, nil
	}
	return r
}

// The cook-slots lock serialises the proof with launch admission, reconcile and finalise.
func (c chefPlace) checkStationRelease(kitchen string, req stationReleaseRequest) error {
	l, found, err := launchRead(c.code, req.Allocation)
	if err != nil {
		return err
	}
	if !found || l.Allocation != req.Allocation || l.Kitchen != kitchen || l.Role == "review" || sliceKey(l.Card, l.Slice) != req.Slice {
		return refuse("wrong-allocation", "The allocation does not name this kitchen's writing station.", "Read the station and launch records, then sign for the current allocation.")
	}
	st, found, err := stationRead(c.code, req.Slice)
	if err != nil {
		return err
	}
	branch := "refs/heads/slice/" + req.Slice
	if !found || st.Allocation != l.Allocation {
		return refuse("wrong-allocation", "The station does not hold this allocation.", "Read the station record and sign for its current allocation.")
	}
	identity := l.Identity
	if l.State != "stopped" || identity == nil || identity.Boot == "" || identity.PGID <= 1 || bootSession() == "" || !groupGone(identity) {
		return refuse("not-stopped", "The allocation's cook process group is not proved stopped.", "Wait for jstack to prove it stopped before signing a release.")
	}
	// Candidate can name an earlier allocation's seal, so check this allocation's own hand-in file.
	_, err = os.Lstat(filepath.Join(cookRecords(c.code), "review", l.Allocation, "handin.json"))
	if st.State == "sealed" || err == nil {
		return refuse("sealed", "This allocation has a sealed hand-in.", "Use the sealed candidate's review, landing or merge-main route.")
	}
	if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if st.State == "dirty" {
		return refuse("dirty", "The station is recorded dirty.", "Preserve its uncommitted work before recovering the station.")
	}
	if st.State != "unresolved" {
		return refuse("not-unresolved", "The station is "+st.State+".", "Use the recovery route for its recorded state.")
	}

	wrongStation := refuse("wrong-station", "The station or its Git directory does not match the allocation.", "Restore the allocated standalone station before signing a release.")
	if st.Slice != req.Slice || st.Card != l.Card || st.Base != l.Base ||
		st.Branch != branch || st.Path != l.Station || st.Path != stationPath(c.code, req.Slice) {
		return wrongStation
	}
	expected := l.StationIdentity
	if req.Identity != nil {
		if expected != nil {
			return refuse("identity-already-recorded", "The allocation already has a recorded station identity.", "Sign the release without adopting a station identity.")
		}
		adopted := req.Identity.repoIdentity()
		expected = &adopted
	}
	if expected == nil {
		return refuse("wrong-station", "The allocation has no recorded station identity.", "Inspect the station before signing a release with --adopt-identity current.")
	}
	actual, err := stationIdentityAt(st.Path)
	if err != nil || actual != *expected {
		return wrongStation
	}
	repo, err := initIdentity(st.Path)
	if err != nil || repo.Root != st.Path || repo.Common != filepath.Join(st.Path, ".git") {
		return wrongStation
	}
	git, err := os.OpenRoot(repo.Common)
	if err != nil {
		return wrongStation
	}
	defer git.Close()
	gate, err := initReadSmall(git, "hooks/pre-commit")
	if err != nil || !strings.HasPrefix(string(gate), "#!/bin/sh\n"+stationGateStamp(req.Allocation)+"\n") {
		return wrongStation
	}
	if actual, err := stationRun(c.ctx, st.Path, "symbolic-ref", "HEAD"); err != nil || actual != branch {
		return refuse("wrong-branch", "The station is not on its allocated slice branch.", "Restore "+branch+" and check its HEAD before signing a release.")
	}
	if head, err := stationRun(c.ctx, st.Path, "rev-parse", "--verify", "HEAD^{commit}"); err != nil || head != req.Head {
		return refuse("wrong-head", "The station HEAD does not match the signed commit.", "Read the station's current HEAD before signing a release.")
	}
	status, err := stationRun(c.ctx, st.Path, "--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")
	if err != nil {
		return refuse("unreadable-station", "Could not verify the station's cleanliness: "+err.Error(), "Restore a readable station before signing a release.")
	}
	if status != "" {
		return refuse("dirty", "The station has uncommitted files.", "Preserve its uncommitted work before recovering the station.")
	}
	return nil
}
