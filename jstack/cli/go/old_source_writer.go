package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// The replacements older writers of the in-repo board name when a bound kitchen refuses them.
const (
	trailRowsReplacement = "Trail rows come through Chiperus's trail_append, from jstack level 1; findings come through report filing and fault rows through jstack itself, from jstack level 4."
	newCardReplacement   = "New cards come from the chef on the kitchen display and from Chiperus through its tools, from jstack level 1."
)

// The Git common folder of the code checkout holding path, or "" when it is in none. path need not exist yet, as a
// trail file's folder may not, so the nearest folder that does decides. A path inside a .plans folder belongs to the
// checkout holding that folder, even when .plans is a repository of its own, so the board's writers take the code
// checkout's binding and old source lock, which the cutover fences.
func gitCommonDirOf(path string) string {
	dir := path
	for at := path; filepath.Dir(at) != at; at = filepath.Dir(at) {
		if filepath.Base(at) == ".plans" {
			dir = filepath.Dir(at)
			break
		}
	}
	for {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			break
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return ""
		}
		dir = parent
	}
	out, err := exec.Command("git", "-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// Holds the old source for an older writer of the in-repo board under path, once a bound kitchen has been told
// which route replaces it. Outside Git there is no binding and no lock. The caller releases after its write.
func oldSourceWriter(path, route, replacement string) (func(), error) {
	common := gitCommonDirOf(path)
	if common == "" {
		return func() {}, nil
	}
	if err := legacyRouteRefusal(common, route, replacement); err != nil {
		return nil, err
	}
	return oldSourceHold(common, route)
}
