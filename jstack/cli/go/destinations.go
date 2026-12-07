package main

// The protected destinations, managed-destinations.json in the owner account: every code and plans checkout jstack
// protects, with its branch and Git identity, in today's version 1 form, which the commit hook and the TypeScript
// routes read too (jstack/cli/legacy-destination.ts). jstack destinations set replaces the whole list as the chef's
// signed operation.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const destinationsFile = "managed-destinations.json"

// One row of the version 1 file.
type destinationRow struct {
	Kind   string `json:"kind"`
	Root   string `json:"root"`
	Common string `json:"common"`
	Device string `json:"device"`
	Inode  string `json:"inode"`
	Ref    string `json:"ref"`
}

// One destination as the chef signs it: {kind, root, branch, identity}.
type destinationRequest struct {
	Kind     string `json:"kind"`
	Root     string `json:"root"`
	Branch   string `json:"branch"`
	Identity string `json:"identity"`
}

type destinationsSetRequest struct {
	Destinations []destinationRequest `json:"destinations"`
}

var destinationRefPart = regexp.MustCompile(`[\x00-\x20\x7f~^:?*\[\\]|\.\.|@\{`)

// A full local branch name, by the same rule as legacy-destination.ts.
func destinationBranch(ref string) bool {
	rest, ok := strings.CutPrefix(ref, "refs/heads/")
	if !ok || rest == "" || destinationRefPart.MatchString(ref) || strings.HasSuffix(ref, ".") {
		return false
	}
	for _, part := range strings.Split(rest, "/") {
		if part == "" || strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return false
		}
	}
	return true
}

// The rows of the owner account at account, none when there is no file yet.
func destinationsRead(account string) ([]destinationRow, error) {
	data, err := os.ReadFile(filepath.Join(account, destinationsFile))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var file struct {
		Version      int              `json:"version"`
		Destinations []destinationRow `json:"destinations"`
	}
	if err := json.Unmarshal(data, &file); err != nil || file.Version != 1 {
		return nil, errors.New("the protected destinations are not a version 1 snapshot")
	}
	return file.Destinations, nil
}

// Whether rows protect the checkout at root as kind, on ref, with that identity.
func destinationsName(rows []destinationRow, kind, root, ref, identity string) bool {
	for _, r := range rows {
		if r.Kind == kind && r.Root == root && r.Ref == ref {
			c := initCheckout{Common: r.Common}
			fmt.Sscan(r.Device, &c.Device)
			fmt.Sscan(r.Inode, &c.Inode)
			return codeIdentity(c) == identity
		}
	}
	return false
}

// The rows a destinations set request makes, each checked against the checkout it names: its main checkout, its
// identity, and its branch a direct commit branch.
func destinationsRows(ctx context.Context, req destinationsSetRequest) ([]destinationRow, error) {
	bad := func(why string) error {
		return refuse("bad-destination", why, "Name each checkout by its main checkout root, a full refs/heads/ branch, its kind, code or plans, and the identity jstack reports for it.")
	}
	var rows []destinationRow
	seen := map[string]bool{}
	for _, d := range req.Destinations {
		if d.Kind != "code" && d.Kind != "plans" {
			return nil, bad("A destination's kind must be code or plans")
		}
		if !filepath.IsAbs(d.Root) || filepath.Clean(d.Root) != d.Root || !destinationBranch(d.Branch) {
			return nil, bad(d.Root + " must be an absolute, clean root with a full branch name")
		}
		c, err := initIdentity(d.Root)
		if err != nil || c.Root != d.Root || c.Worktree != d.Root {
			return nil, bad(d.Root + " is not the main checkout of a Git repository")
		}
		if codeIdentity(c) != d.Identity {
			return nil, bad(d.Root + "'s Git folder is not the one signed")
		}
		if seen[d.Root] || seen[c.Common] {
			return nil, bad(d.Root + " is named twice")
		}
		seen[d.Root], seen[c.Common] = true, true
		if err := initLandingRefGit(ctx, c, "symbolic-ref", "-q", d.Branch).Run(); !initLandingRefExitOne(err) {
			return nil, bad(d.Branch + " in " + d.Root + " must be a direct branch")
		}
		if kind, err := initLandingRefRead(ctx, c, "cat-file", "-t", d.Branch); err != nil || kind != "commit\n" {
			return nil, bad(d.Branch + " in " + d.Root + " must name a commit")
		}
		rows = append(rows, destinationRow{d.Kind, d.Root, c.Common, fmt.Sprint(c.Device), fmt.Sprint(c.Inode), d.Branch})
	}
	return rows, nil
}

// The file's bytes for rows, as legacy-destination.ts writes it.
func destinationsBytes(rows []destinationRow) ([]byte, error) {
	if rows == nil {
		rows = []destinationRow{}
	}
	data, err := json.Marshal(map[string]any{"version": 1, "destinations": rows})
	return append(data, '\n'), err
}
