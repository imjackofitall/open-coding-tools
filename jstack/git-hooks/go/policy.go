package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

func (g gate) cookSlice() string {
	slice, orch := os.Getenv("COOK_SLICE"), os.Getenv("COOK_ORCH")
	if abs, _ := filepath.Abs(orch); slice != "" && (orch == "" || abs == filepath.Join(g.main, ".scratch/orchestration")) {
		return slice
	}
	if filepath.Dir(g.root) == filepath.Join(g.main, ".stations") {
		return filepath.Base(g.root)
	}
	return ""
}

func underPath(rel string, entries []string) bool {
	for _, entry := range entries {
		p := entry
		if strings.HasPrefix(p, "/") || strings.HasPrefix(p, "./") {
			p = strings.TrimLeft(strings.TrimPrefix(p, "."), "/")
		}
		p = strings.TrimRight(p, "/")
		if rel == p || strings.HasPrefix(rel, p+"/") {
			return true
		}
	}
	return false
}

var sliceName = regexp.MustCompile(`^[A-Za-z0-9][\w.-]*$`)
var ownsLine = regexp.MustCompile(`(?m)^\s*Owns:\s*(.*)$`)
var ownNote = regexp.MustCompile(`\([^)]*\)`)
var ownStop = regexp.MustCompile(`\.(?:\s|$)`)

func (g gate) stationProblems(slice string, rows []row) ([]string, error) {
	ref := trim(git("symbolic-ref", "-q", "HEAD").stdout)
	if ref == "" {
		ref = "detached HEAD"
	}
	if !sliceName.MatchString(slice) || g.root != filepath.Join(g.main, ".stations", slice) || ref != "refs/heads/slice/"+slice {
		return []string{fmt.Sprintf("STATION-GATE-1: A cook cannot commit at %s in %s. Commit in .stations/%s on slice/%s.", ref, g.root, slice, slice)}, nil
	}
	brief := filepath.Join(g.main, ".scratch/orchestration/sent", slice+".md")
	text, err := os.ReadFile(brief)
	if os.IsNotExist(err) {
		return []string{fmt.Sprintf("STATION-GATE-1: No sent brief at %s. Ask the coordinator to open the cook with an Owns: list.", brief)}, nil
	}
	if err != nil {
		return nil, err
	}
	var owned []string
	for _, m := range ownsLine.FindAllStringSubmatch(string(text), -1) {
		line := ownStop.Split(ownNote.ReplaceAllString(m[1], ""), 2)[0]
		for part := range strings.SplitSeq(line, ",") {
			fields := strings.Fields(strings.ReplaceAll(trim(part), "`", ""))
			if len(fields) > 0 {
				owned = append(owned, fields[0])
			}
		}
	}
	if len(owned) == 0 {
		return []string{fmt.Sprintf("STATION-GATE-1: %s has no owned paths. Ask the coordinator to fill in its Owns: list.", brief)}, nil
	}
	var out []string
	for _, r := range rows {
		if !underPath(r.rel, owned) {
			out = append(out, fmt.Sprintf("STATION-GATE-1: %s is not in this brief's Owns: list. Unstage it or have the coordinator extend the brief.", r.rel))
		}
	}
	return out, nil
}

var spellings = map[string]string{
	"analyze": "analyse", "behavior": "behaviour", "canceled": "cancelled", "catalog": "catalogue",
	"center": "centre", "color": "colour", "defense": "defence", "favorite": "favourite", "gray": "grey",
	"labeled": "labelled", "modeling": "modelling", "organization": "organisation", "organize": "organise",
	"organized": "organised", "recognize": "recognise", "traveled": "travelled", "traveling": "travelling",
}

var fenceMark = regexp.MustCompile("^(`{3,}|~{3,})(.*)$")
var literal = regexp.MustCompile("^“[^”]*”|^‘[^’]*’|^\"(?:\\\\.|[^\"\\\\])*\"|^https?://[^\\s)>]+")
var proseWords = regexp.MustCompile(`[A-Za-z0-9_]+|[—―–]|--?`)

func wordByte(b byte) bool {
	return b == '_' || b >= '0' && b <= '9' || b >= 'A' && b <= 'Z' || b >= 'a' && b <= 'z'
}

func unquoteProse(line string) string {
	var out strings.Builder
	for i := 0; i < len(line); {
		rest := line[i:]
		n := 0
		switch rest[0] {
		case '`':
			width := len(rest) - len(strings.TrimLeft(rest, "`"))
			for j := width; j < len(rest); {
				k := strings.IndexByte(rest[j:], '`')
				if k < 0 {
					break
				}
				j += k
				end := j + len(rest[j:]) - len(strings.TrimLeft(rest[j:], "`"))
				if end-j == width {
					n = end
					break
				}
				j = end
			}
		case '\'':
			if i == 0 || !(wordByte(line[i-1]) || line[i-1] == '\'') {
				if j := strings.IndexByte(rest[1:], '\'') + 2; j > 1 && (j == len(rest) || !wordByte(rest[j])) {
					n = j
				}
			}
		case 'h', '"', 0xe2:
			if at := literal.FindStringIndex(rest); at != nil {
				n = at[1]
			}
		}
		if n > 0 {
			out.WriteByte(' ')
			i += n
		} else {
			out.WriteByte(line[i])
			i++
		}
	}
	return trim(out.String())
}

func proseLines(text string, visit func(int, string)) {
	fence := ""
	front := false
	for i, line := range strings.Split(text, "\n") {
		stripped := trim(line)
		if i == 0 && stripped == "---" {
			front = true
			continue
		}
		if front {
			front = stripped != "---"
			continue
		}
		marker := fenceMark.FindStringSubmatch(stripped)
		if fence != "" {
			if marker != nil && strings.HasPrefix(marker[1], fence) && trim(marker[2]) == "" {
				fence = ""
			}
			continue
		}
		if marker != nil {
			fence = marker[1]
			continue
		}
		if !strings.HasPrefix(stripped, ">") && !strings.HasPrefix(line, "    ") && !strings.HasPrefix(line, "\t") {
			visit(i+1, unquoteProse(line))
		}
	}
}

// Every prose line of a touched file is checked, including lines that were already there: touching a file means
// leaving it clean (the scout rule, C-CHANGE-3). Quotes and commands are skipped by proseLines.
func proseProblems(rel, after string) []string {
	var out []string
	proseLines(after, func(n int, line string) {
		for _, at := range proseWords.FindAllStringIndex(line, -1) {
			word := line[at[0]:at[1]]
			key := strings.ToLower(word)
			fix := ""
			switch {
			case spellings[key] != "":
				instead := spellings[key]
				if word[0] == strings.ToUpper(word)[0] {
					instead = strings.ToUpper(instead[:1]) + instead[1:]
				}
				fix = "replace " + word + " with " + instead + "."
			case key == "yaml":
				fix = "replace " + word + " with front matter when referring to document metadata, or quote the format's name."
			case word == "—" || word == "―":
				fix = "replace the em dash or its stand-in with punctuation."
			case word == "-" || word == "--" || word == "–":
				prev, _ := utf8.DecodeLastRuneInString(line[:at[0]])
				next, _ := utf8.DecodeRuneInString(line[at[1]:])
				if jsWhitespace(prev) && jsWhitespace(next) {
					fix = "replace the em dash or its stand-in with punctuation."
				}
			}
			if fix != "" {
				out = append(out, fmt.Sprintf("STATION-GATE-5: %s:%d: %s", rel, n, fix))
			}
		}
	})
	return out
}

func blob(sha string) (string, error) {
	if zero.MatchString(sha) {
		return "", nil
	}
	r := git("cat-file", "blob", sha)
	if r.err != nil {
		return "", fmt.Errorf("git could not read blob %s: %s", sha, trim(r.stderr))
	}
	return r.stdout, nil
}

var forbiddenExt = regexp.MustCompile(`^\.(py[wi]?|java)$`)
var forbiddenShebang = regexp.MustCompile(`^#![ \t]*(?:[^` + jsSpaceRunes + `]*/)?(?:env(?:[ \t]+-S)?[ \t]+(?:[^` + jsSpaceRunes + `]*/)?)?(?:python(?:\d+(?:\.\d+)?)?|java)(?:` + jsSpace + `|$)`)

func materialProblems(rows []row, rules rules, station bool) ([]string, error) {
	var out []string
	for _, r := range rows {
		if !strings.HasPrefix(r.mode, "100") {
			continue
		}
		name := filepath.Base(r.rel)
		ext := strings.ToLower(filepath.Ext(name))
		if strings.EqualFold(ext, name) || name == ".." {
			ext = ""
		}
		manifest := station && name == "package.json"
		prose := station && (ext == ".md" || ext == ".mdx" || ext == ".txt")
		entry := ext == "" || ext == ".sh" || r.mode == "100755"
		runtime := forbiddenExt.MatchString(ext)
		var after string
		if manifest || prose || entry && !runtime {
			var err error
			after, err = blob(r.next)
			if err != nil {
				return nil, err
			}
		}
		if (runtime || entry && forbiddenShebang.MatchString(after)) && !underPath(r.rel, rules.runtimeExceptions) {
			out = append(out, fmt.Sprintf("STATION-GATE-4: %s uses a forbidden runtime. Use Node and TypeScript or declare its path in kitchen.config [git] runtime_exceptions.", r.rel))
		}
		if manifest || prose {
			before, err := blob(r.old)
			if err != nil {
				return nil, err
			}
			if manifest {
				out = append(out, dependencyProblems(r.rel, before, after, rules.dependencyExceptions)...)
			} else {
				out = append(out, proseProblems(r.rel, after)...)
			}
		}
	}
	return out, nil
}

type dependency struct {
	name string
	spec json.RawMessage
}

func dependencies(raw json.RawMessage) []dependency {
	d := json.NewDecoder(bytes.NewReader(raw))
	token, _ := d.Token()
	var list []dependency
	switch v := token.(type) {
	case string:
		for i, c := range utf16.Encode([]rune(v)) {
			list = append(list, dependency{strconv.Itoa(i), json.RawMessage(fmt.Sprintf(`"\u%04x"`, c))})
		}
	case json.Delim:
		for d.More() && (v == '{' || v == '[') {
			name := strconv.Itoa(len(list))
			if v == '{' {
				k, _ := d.Token()
				name = k.(string)
			}
			var value json.RawMessage
			_ = d.Decode(&value) // The containing manifest has already been parsed.
			if i := slices.IndexFunc(list, func(p dependency) bool { return p.name == name }); i >= 0 {
				list[i].spec = value
			} else {
				list = append(list, dependency{name, value})
			}
		}
	}
	// JavaScript iterates array-index keys first and leaves other keys in document order.
	index := func(s string) uint64 {
		const nonIndex = 1<<32 - 1
		n, err := strconv.ParseUint(s, 10, 32)
		if err != nil || strconv.FormatUint(n, 10) != s {
			return nonIndex
		}
		return n
	}
	slices.SortStableFunc(list, func(a, b dependency) int { return int(index(a.name)) - int(index(b.name)) })
	return list
}

func sameSpec(a, b json.RawMessage) bool {
	var first, second any
	if json.Unmarshal(a, &first) != nil || json.Unmarshal(b, &second) != nil {
		return false
	}
	switch first.(type) {
	case map[string]any, []any:
		return false // JavaScript compares objects from the two manifests by identity.
	}
	return first == second
}

func dependencyProblems(rel, before, after string, exceptions []string) []string {
	if before == "" {
		before = "{}"
	}
	malformed := func(why string) []string {
		return []string{fmt.Sprintf("STATION-GATE-4: %s dependencies could not be checked. Fix the manifest: %s", rel, why)}
	}
	var old, next json.RawMessage
	for i, text := range []string{before, after} {
		dst := []*json.RawMessage{&old, &next}[i]
		if err := json.Unmarshal([]byte(text), dst); err != nil {
			return malformed(err.Error())
		}
	}
	if string(next) == "null" {
		return malformed("null is not an object (evaluating 'after[kind]')")
	}
	oldFields, newFields := dependencies(old), dependencies(next)
	value := func(m []dependency, kind string) []dependency {
		for _, p := range m {
			if p.name == kind {
				return dependencies(p.spec)
			}
		}
		return nil
	}
	var out []string
	for _, kind := range []string{"dependencies", "devDependencies", "optionalDependencies", "peerDependencies"} {
		previous := value(oldFields, kind)
		for _, p := range value(newFields, kind) {
			if string(old) == "null" {
				return append(out, malformed("null is not an object (evaluating 'before[kind]')")...)
			}
			i := slices.IndexFunc(previous, func(o dependency) bool { return o.name == p.name })
			if (i < 0 || !sameSpec(p.spec, previous[i].spec)) && !slices.Contains(exceptions, p.name) {
				out = append(out, fmt.Sprintf("STATION-GATE-4: %s changes %s.%s. Remove the change or declare %s in kitchen.config [git] dependency_exceptions.", rel, kind, p.name, p.name))
			}
		}
	}
	return out
}

func (g gate) commitProblems(rows []row) ([]string, error) {
	cook := g.cookSlice()
	if cook != "" {
		if out, err := g.stationProblems(cook, rows); err != nil || len(out) > 0 {
			return out, err
		}
	}
	rules, err := g.kitchenRules()
	if err != nil {
		return nil, err
	}
	if out, err := materialProblems(rows, rules, cook != ""); err != nil || len(out) > 0 {
		return out, err
	}
	return g.preCommit(rows)
}

var objectID = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

func (g gate) prePush(remote, lines string) []string {
	if g.cookSlice() != "" {
		return []string{"STATION-GATE-3: A cook cannot push. Leave the commit in its station for integration."}
	}
	var blocked, tips, known []string
	for line := range strings.SplitSeq(trim(lines), "\n") {
		if line == "" {
			continue
		}
		f := strings.Fields(line)
		if len(f) != 4 || !objectID.MatchString(f[1]) || !objectID.MatchString(f[3]) {
			return []string{"git gave an invalid ref update, so this push can't be checked."}
		}
		local, ref, theirs := f[1], f[2], f[3]
		if !zero.MatchString(theirs) && local != theirs && (zero.MatchString(local) || !strings.HasPrefix(ref, "refs/heads/") || git("merge-base", "--is-ancestor", theirs, local).err != nil) {
			blocked = append(blocked, fmt.Sprintf("STATION-GATE-3: %s would not fast-forward. Fetch and integrate the remote changes before pushing; do not replace or delete the ref.", ref))
		}
		if !zero.MatchString(local) {
			tips = append(tips, local)
			if !zero.MatchString(theirs) {
				known = append(known, "^"+theirs)
			}
		}
	}
	if len(blocked) > 0 {
		return blocked
	}
	rules, err := g.kitchenRules()
	if err != nil {
		return []string{"kitchen.config can't be read, so this push can't be checked for private paths or emails: " + err.Error()}
	}
	if len(tips) == 0 || len(rules.privatePaths)+len(rules.emails) == 0 {
		return nil
	}
	revs := append(append(tips, known...), "--not", "--remotes="+remote)
	var out []string
	logFailure := func(r result) []string {
		return []string{"git log could not list the commits this push sends, so it can't be checked:\n" + trim(r.stderr)}
	}
	if len(rules.privatePaths) > 0 {
		r := git(append([]string{"log", "-z", "--format=%x01%h %s", "--name-only", "--diff-filter=d", "--no-renames", "-c"}, revs...)...)
		if r.err != nil {
			return logFailure(r)
		}
		var hits []string
		for chunk := range strings.SplitSeq(r.stdout, "\x01") {
			commit, paths, _ := strings.Cut(chunk, "\x00")
			for p := range strings.SplitSeq(paths, "\x00") {
				if p = strings.TrimPrefix(p, "\n"); p != "" && underPath(p, rules.privatePaths) {
					hits = append(hits, fmt.Sprintf("%s, added by %s", p, strings.TrimPrefix(commit, "\n")))
				}
			}
		}
		if len(hits) > 0 {
			out = append(out, fmt.Sprintf(`This push would make public what kitchen.config's [paths] private (%s) keeps private:
  %s
Take each out of those commits before pushing (git rm --cached <path>, then amend, or rebase the commits that add it), or, if it is meant to be public, drop it from [paths] private.`, strings.Join(rules.privatePaths, ", "), showHits(hits)))
		}
	}
	if len(rules.emails) > 0 {
		r := git(append([]string{"log", "--format=%h%x00%ae%x00%ce%x00%s"}, revs...)...)
		if r.err != nil {
			return logFailure(r)
		}
		var hits []string
		for line := range strings.SplitSeq(r.stdout, "\n") {
			if line == "" {
				continue
			}
			f := strings.Split(line, "\x00")
			if len(f) < 4 {
				return []string{"git log returned an invalid commit, so this push can't be checked."}
			}
			var other []string
			for _, email := range f[1:3] {
				if !slices.Contains(rules.emails, strings.ToLower(email)) && !slices.Contains(other, email) {
					other = append(other, email)
				}
			}
			if len(other) > 0 {
				hits = append(hits, fmt.Sprintf("%s %s, by %s", f[0], f[3], strings.Join(other, " and ")))
			}
		}
		if len(hits) > 0 {
			out = append(out, fmt.Sprintf(`This push would make public commits by an email kitchen.config's [git] emails (%s) leaves out:
  %s
Rewrite each under the kitchen's email before pushing (git commit --amend --reset-author --no-edit for the last one, or git rebase -r --exec 'git commit --amend --no-edit --reset-author' <base>), or, if that email is meant to be public, add it to [git] emails.`, strings.Join(rules.emails, ", "), showHits(hits)))
		}
	}
	return out
}

func showHits(hits []string) string {
	if len(hits) <= 20 {
		return strings.Join(hits, "\n  ")
	}
	return strings.Join(hits[:20], "\n  ") + fmt.Sprintf("\n  and %d more", len(hits)-20)
}
