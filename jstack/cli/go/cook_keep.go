package main

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
)

type stationKeepRecord struct {
	stationStop
	Commit    string `json:"commit"`
	Operation string `json:"operation"`
}

func stationKeepFile(code initCheckout, allocation string) string {
	return filepath.Join(cookRecords(code), "station-keeps", allocation+".json")
}

// station keep (specifications/jstack/architecture.md, "Station recovery"): the chef keeps a stopped, unsealed, dirty
// station's uncommitted work as one wip: commit on its slice branch, so the station is parked and resume_cook takes
// it. The commit is built before the operation is recorded, at the signed time, so preparing it again makes the same
// commit. Its ref move is the commit point, and the keep record follows it.
func (c chefPlace) keepStation(b *bindingFile) chefRoute {
	r := c.kitchenRoute("station keep", b.Binding.Kitchen)
	r.Stranded = nil
	r.NoRefusalRecord = true
	r.Result = func(rec opRecord) any {
		var req stationStop
		json.Unmarshal(rec.Request, &req)
		return struct {
			stationStop
			Commit string `json:"commit"`
			State  string `json:"state"`
		}{req, rec.Effects[0].After, "parked"}
	}
	r.Prepare = func(e chefEnvelopeSigned, _ json.RawMessage, committed bool) (chefPrepared, error) {
		var req stationStop
		if strictDecode(e.Request, &req) != nil || !initStationName.MatchString(req.Slice) ||
			!initAllocationID.MatchString(req.Allocation) || !initCommitID.MatchString(req.Head) {
			return chefPrepared{}, refuse("bad-request", "The keep needs a station key, allocation ID and full HEAD commit.", "Run jstack station keep with --slice, --allocation and --head.")
		}
		id := operationKey(e.Destination, "chef", e.Operation)
		station := stationPath(c.code, req.Slice)
		var candidate string
		if committed {
			rec, err := opRead(r.Records, id)
			if err != nil || rec == nil || len(rec.Effects) != 3 {
				return chefPrepared{}, fmt.Errorf("operation %s has no recorded commit", id)
			}
			candidate = rec.Effects[0].After
		} else {
			current, err := kitchenResolve(c.ctx, c.code, c.account)
			if err != nil {
				return chefPrepared{}, err
			}
			if current.State != bindingLive {
				return chefPrepared{}, refuse("not-live", "The kitchen's binding is not live.", "Finish the kitchen's binding before keeping a station.")
			}
			l, _, err := c.checkStoppedStation(current.Binding.Kitchen, "keep", "dirty", req, nil)
			if err != nil {
				return chefPrepared{}, err
			}
			if candidate, err = c.keepCommit(l, req, e.Time); err != nil {
				return chefPrepared{}, err
			}
		}
		repo, err := initIdentity(station)
		if err != nil {
			return chefPrepared{}, err
		}
		data, err := json.Marshal(stationKeepRecord{req, candidate, id})
		if err != nil {
			return chefPrepared{}, err
		}
		branch := "refs/heads/slice/" + req.Slice
		return chefPrepared{
			Effects: []chefEffect{
				{Target: station + "#" + branch, After: candidate,
					State: func() (string, error) { return plansHolds(c.ctx, repo, branch, candidate) },
					Do: func() error {
						if err := initLandingRefGit(c.ctx, repo, "update-ref", "-m", "jstack station keep "+candidate, branch, candidate, req.Head).Run(); err != nil {
							return err
						}
						return syncLandingRef(repo, branch)
					},
					Evidence: eventEvidence{Kind: "commit", Target: station, Name: branch, After: candidate}},
				// The station's own index still holds the old HEAD until it is read again from the kept commit. A
				// recovery that finds the commit made reads it again.
				{Target: station + "#index", After: "read",
					State:    func() (string, error) { return "", nil },
					Do:       func() error { _, err := stationRun(c.ctx, station, "reset", "-q"); return err },
					Evidence: eventEvidence{Kind: "index"}},
				chefFileEffect(stationKeepFile(c.code, req.Allocation), data),
			},
			Events: []event{{Kind: "park", Subject: req.Slice, Outcome: "parked", Record: "station-keeps/" + req.Allocation, Final: true}},
		}, nil
	}
	return r
}

// The wip: commit of every changed and untracked file in the stopped allocation's station, ignored files excepted,
// on the signed HEAD, made at the signed time so it is the same commit each time. Nothing is committed when a changed
// path is outside the allocation's paths.
func (c chefPlace) keepCommit(l launchRecord, req stationStop, at int64) (string, error) {
	status, err := stationGit(c.ctx, l.Station, "--no-optional-locks", "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none").Output()
	if err != nil {
		return "", refuse("unreadable-station", "Could not read the station's changed files: "+err.Error(), "Restore a readable station before signing a keep.")
	}
	var changed, outside []string
	for _, entry := range strings.Split(string(status), "\x00") {
		if len(entry) < 4 {
			continue
		}
		changed = append(changed, entry[3:])
		if !grantHolds(l.Paths, entry[3:]) {
			outside = append(outside, entry[3:])
		}
	}
	if len(outside) > 0 {
		return "", refuse("outside-allocation", "Changed paths outside the allocation's paths: "+strings.Join(outside, ", ")+".",
			"Decide what to do with those paths in the station, then sign the keep again.")
	}
	if len(changed) == 0 {
		return "", refuse("clean", "The station has nothing uncommitted to keep.", "Read the station's state again.")
	}
	tree, err := stationTree(c.ctx, l.Station)
	if err != nil {
		return "", err
	}
	date := "@" + strconv.FormatInt(at, 10) + " +0000"
	cmd := stationGit(c.ctx, l.Station, "commit-tree", "--no-gpg-sign", tree, "-p", req.Head, "-m", "wip: kept after "+req.Allocation+" stopped")
	cmd.Env = append(cmd.Env, "GIT_AUTHOR_NAME=jstack", "GIT_AUTHOR_EMAIL=jstack@jstack.invalid", "GIT_AUTHOR_DATE="+date,
		"GIT_COMMITTER_NAME=jstack", "GIT_COMMITTER_EMAIL=jstack@jstack.invalid", "GIT_COMMITTER_DATE="+date)
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("git commit-tree: %w", err)
	}
	return strings.TrimSpace(string(out)), nil
}
