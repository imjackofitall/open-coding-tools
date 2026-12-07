package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	briefHeading  = regexp.MustCompile(`(?m)^#{1,6}[\t ]+(.+)$`)
	briefID       = regexp.MustCompile(`^([A-Z][A-Z0-9]*-[1-9][0-9]*)(?:[:\s]|$)`)
	briefLaunch   = regexp.MustCompile("\\bopen-cook\\.ts[ \t]+([\\w.-]+)[ \t]+[^\\r\\n]*?--(?:card|serves)[ \t]+([A-Z][A-Z0-9]*-[1-9][0-9]*)(?:\\s|`|$)")
	briefCheck    = regexp.MustCompile("(?m)^source[ \t]+\\S*/card-commands\\.sh[ \t]+([A-Z][A-Z0-9]*-[1-9][0-9]*)(?:\\s|`|$)")
	reviewVerdict = regexp.MustCompile(`^(PASS|ISSUES|BLOCKED)[ \t]+([a-f0-9]{7,64})$`)
	tastePass     = regexp.MustCompile(`^PASS\s+([0-9a-f]{7,40})\b`)
)

func integrateCard(root, slice string) string {
	regular := func(file string) string {
		if st, err := os.Stat(file); err == nil && st.Mode().IsRegular() {
			return read(file)
		}
		return ""
	}
	for _, dir := range []string{sentDir, filepath.Join(orch, "slices")} {
		brief := regular(filepath.Join(root, dir, slice+".md"))
		if heading := briefHeading.FindStringSubmatch(brief); heading != nil {
			if id := briefID.FindStringSubmatch(heading[1]); id != nil {
				return id[1]
			}
		}
		for _, launch := range briefLaunch.FindAllStringSubmatch(brief, -1) {
			if launch[1] == slice {
				return launch[2]
			}
		}
	}
	if id := briefCheck.FindStringSubmatch(regular(filepath.Join(root, orch, "checks", slice+".sh"))); id != nil {
		return id[1]
	}
	return ""
}

func reviewCook(author, cook string) bool {
	if cook == "" {
		return false
	}
	word := func(r rune) bool { return r == '_' || unicode.IsLetter(r) || unicode.IsNumber(r) }
	for _, m := range regexp.MustCompile(`(?i)`+regexp.QuoteMeta(cook)).FindAllStringIndex(author, -1) {
		before, _ := utf8.DecodeLastRuneInString(author[:m[0]])
		after, _ := utf8.DecodeRuneInString(author[m[1]:])
		if !word(before) && !word(after) {
			return true
		}
	}
	return false
}

func integrationPNG(file string) bool {
	st, err := os.Lstat(file)
	if err != nil || !st.Mode().IsRegular() || st.Size() <= 8 {
		return false
	}
	f, err := os.Open(file)
	if err != nil {
		return false
	}
	defer f.Close()
	var header [8]byte
	_, err = io.ReadFull(f, header[:])
	return err == nil && string(header[:]) == "\x89PNG\r\n\x1a\n"
}

func integrationReview(root string, a integrationArgs, s stationInfo, head, trail string, slicePaths []string, visible bool, lastLane *string) *issue {
	dir := filepath.Join(lanesDir, a.slice)
	file := filepath.Join(dir, "review.md")
	problem := file + " is missing"
	missing := ""
	if st, err := os.Stat(filepath.Join(root, file)); err == nil && st.Mode().IsRegular() {
		lines := strings.SplitN(read(filepath.Join(root, file)), "\n", 4)
		line := func(n int, prefix string) string {
			if n < len(lines) && strings.HasPrefix(lines[n], prefix) {
				return strings.TrimSpace(strings.TrimPrefix(lines[n], prefix))
			}
			return ""
		}
		verdict := reviewVerdict.FindStringSubmatch(strings.TrimSpace(lines[0]))
		author, command := line(1, "By:"), line(2, "Command:")
		result, ref, why := "BLOCKED", "", ""
		if verdict == nil {
			why = "has no verdict with a commit on its first line"
		} else {
			ref = verdict[2]
			at := ref
			if ref != head {
				at = strings.TrimSpace(git(root, "rev-parse", "--verify", "--quiet", ref+"^{commit}").stdout)
			}
			cooked := reviewCook(author, s.Holder)
			for _, cook := range s.History {
				cooked = cooked || reviewCook(author, cook)
			}
			switch {
			case at != head && (at == "" || !integrationAncestor(root, at, head) || len(integrationStale(integrationPaths(root, at+".."+head), slicePaths)) != 0):
				why = "is stale: it names " + ref
			case author == "":
				why = "names no author"
			case cooked:
				why = "is by " + author + ", who cooked the slice"
			case command == "":
				why = "names no check"
			default:
				result = verdict[1]
				if result != "PASS" {
					why = "says " + result
				}
			}
		}
		problem = ""
		if why != "" {
			problem = file + " " + why
		} else if visible {
			for _, name := range []string{"before.png", "after.png"} {
				if shot := filepath.Join(dir, name); !integrationPNG(filepath.Join(root, shot)) {
					missing = shot
					problem = shot + " is missing or is not a PNG"
					result = "BLOCKED"
					break
				}
			}
		}
		evidence := file
		for _, value := range []string{ref, command} {
			if value != "" {
				evidence += "; " + value
			}
		}
		row := []string{"lane", "Independent review", integrationDefault(problem, "Reviewed by "+author), evidence, result, a.slice}
		key, _ := json.Marshal(row)
		if trail != "" && string(key) != *lastLane {
			if err := integrationTrail(filepath.Join(root, trail), row); err != nil {
				return &issue{Code: "trail-failed", Message: err.Error(), Fix: "write the review to " + trail}
			}
		}
		*lastLane = string(key)
	}
	if problem == "" {
		return nil
	}
	code, screen, shots := "lane-evidence", "", ""
	if missing != "" {
		code = "surface-review"
	}
	if visible {
		screen = " on the affected screen (including Verify if affected)"
		shots = "Save before.png and after.png beside " + file + ".\n"
	}
	retry := "bun " + q(integrationScript(root)) + " integrate " + q(a.slice) + " --trail " + q(trail)
	for _, flag := range []struct {
		set  bool
		name string
	}{{a.keepOpen, "keep-open"}, {a.noRebuild, "no-rebuild"}} {
		if flag.set {
			retry += " --" + flag.name
		}
	}
	if a.push != "" {
		retry += " --push " + q(a.push)
	}
	if a.tell != "" {
		retry += " --tell " + q(a.tell)
	}
	return &issue{Code: code, Message: fmt.Sprintf("required review of %s: %s", integrationShort(head), problem), Fix: fmt.Sprintf("Have a reviewer who never held %s's lease check %s%s.\nFrom the kitchen root, run: mkdir -p %s && \"${EDITOR:-vi}\" %s\nAfter the review passes, write these three lines, replacing the placeholders:\nPASS %s\nBy: <reviewer name>\nCommand: <check run>\n%sThen run: %s", a.slice, head, screen, q(dir), q(file), head, shots, retry)}
}

func integrationTasted(root, to, head string) bool {
	dir := filepath.Join(root, lanesDir)
	lanes, _ := os.ReadDir(dir)
	for _, lane := range lanes {
		verdict := filepath.Join(dir, lane.Name(), "verdict.md")
		if !exists(verdict) {
			continue
		}
		line, _, _ := strings.Cut(read(verdict), "\n")
		if pass := tastePass.FindStringSubmatch(strings.TrimSpace(line)); pass != nil && (strings.HasPrefix(to, pass[1]) || strings.HasPrefix(head, pass[1])) {
			return true
		}
	}
	return false
}
