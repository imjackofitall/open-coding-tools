package main

import (
	"fmt"
	"os"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

const fileCap = 1024 * 1024

func skipDirectory(name string) bool {
	if strings.HasPrefix(name, ".") {
		return name != ".plans"
	}
	switch name {
	case "node_modules", "build", "dist", "target", "vendor", "archive", "__pycache__", "coverage", "Pods", "DerivedData":
		return true
	}
	return false
}

// Javascript orders paths by UTF-16 code units, not UTF-8 bytes.
func pathOrder(a, b string) int {
	for i := range min(len(a), len(b)) {
		if a[i] == b[i] {
			continue
		}
		if a[i] >= 0xee && a[i] < 0xf0 && b[i] >= 0xf0 {
			return 1
		}
		if b[i] >= 0xee && b[i] < 0xf0 && a[i] >= 0xf0 {
			return -1
		}
		break
	}
	return strings.Compare(a, b)
}

func (t tree) walk() ([]string, error) {
	var files []string
	var visit func(string) error
	visit = func(dir string) error {
		entries, err := os.ReadDir(t.path(dir))
		if err != nil {
			return err
		}
		slices.SortFunc(entries, func(a, b os.DirEntry) int { return pathOrder(a.Name(), b.Name()) })
		for _, e := range entries {
			rel := path.Join(dir, e.Name())
			if e.IsDir() && !skipDirectory(e.Name()) {
				if err := visit(rel); err != nil {
					return err
				}
			} else if e.Type().IsRegular() {
				files = append(files, rel)
			}
		}
		return nil
	}
	err := visit("")
	return files, err
}

func (t tree) read(rel string) string {
	if text, ok := t.texts[rel]; ok {
		return text
	}
	var text string
	if info, err := os.Stat(t.path(rel)); err == nil && info.Size() <= fileCap {
		if data, err := os.ReadFile(t.path(rel)); err == nil {
			text = string(data)
			if !utf8.ValidString(text) {
				text = strings.ToValidUTF8(text, "\uFFFD")
			}
		}
	}
	t.texts[rel] = text
	return text
}

func lineAt(text string, offset int) int { return 1 + strings.Count(text[:offset], "\n") }

var testName = regexp.MustCompile(`^test_.*\.py$|_test\.(py|go)$|\.(test|spec)\.`)
var nodeExt = regexp.MustCompile(`\.[cm]?[jt]sx?$`)
var reqExt = regexp.MustCompile(`\.(py|sh|bash|zsh|js|mjs|cjs|ts|tsx|jsx|swift|go|rs|rb|java|kt|c|h|cc|cpp|m|mm|bend|toml|ya?ml|md)$`)

func isTest(rel string) bool {
	dir, name := path.Split(rel)
	if testName.MatchString(name) {
		return true
	}
	for part := range strings.SplitSeq(dir, "/") {
		if part == "test" || part == "tests" || part == "__tests__" || strings.HasSuffix(part, "Tests") {
			return true
		}
	}
	return false
}

type testRef struct {
	Name string `json:"name"`
	File string `json:"file"`
	Line int    `json:"line"`
}

type test struct {
	testRef
	aliases []string
}

var pyTest = regexp.MustCompile(`(?m)^[ \t]*(?:async[ \t]+)?def[ \t]+(test\w*)[ \t]*\(`)
var nodeTest = regexp.MustCompile(`\b(?:test|it)(?:\.\w+)?\(` + ws + `*(?:'((?:\\[^\r\n\x{2028}\x{2029}]|[^'\\])*)'|"((?:\\[^\r\n\x{2028}\x{2029}]|[^"\\])*)"|\x60((?:\\[^\r\n\x{2028}\x{2029}]|[^\x60\\])*)\x60)`)
var goTest = regexp.MustCompile(`(?m)^func\s+(Test\w+)\s*\(`)
var rustTest = regexp.MustCompile(`#\[(?:tokio::)?test\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)`)
var swiftTest = regexp.MustCompile(`@Test\b(?:\s*\(\s*"((?:\\.|[^"\\])*)")?`)
var swiftFunc = regexp.MustCompile(`\bfunc\s+(\w+)`)
var xcTest = regexp.MustCompile(`\bfunc\s+(test\w*)\s*\(`)

func (t tree) tests(files []string) []*test {
	var found []*test
	each := func(rel string, re *regexp.Regexp) {
		text := t.read(rel)
		line, last := 1, 0
		for _, m := range re.FindAllStringSubmatchIndex(text, -1) {
			line += strings.Count(text[last:m[0]], "\n")
			last = m[0]
			for i := 2; i < len(m); i += 2 {
				if m[i] >= 0 {
					found = append(found, &test{testRef{text[m[i]:m[i+1]], rel, line}, nil})
					break
				}
			}
		}
	}
	for _, rel := range files {
		if strings.HasSuffix(rel, ".rs") {
			each(rel, rustTest)
		}
		if !isTest(rel) {
			continue
		}
		switch {
		case strings.HasSuffix(rel, ".py"):
			each(rel, pyTest)
		case strings.HasSuffix(rel, "_test.go"):
			each(rel, goTest)
		case nodeExt.MatchString(rel):
			each(rel, nodeTest)
		case strings.HasSuffix(rel, ".test.sh"):
			found = append(found, &test{testRef{path.Base(rel), rel, 1}, []string{rel}})
		case strings.HasSuffix(rel, ".swift"):
			lines := strings.Split(t.read(rel), "\n")
			for i, line := range lines {
				if strings.HasPrefix(trimLeft(line), "//") {
					continue
				}
				if m := swiftTest.FindStringSubmatch(line); m != nil {
					var aliases []string
					if m[1] != "" {
						aliases = append(aliases, m[1])
					}
					for _, next := range lines[i:min(i+8, len(lines))] {
						if fn := swiftFunc.FindStringSubmatch(next); fn != nil {
							aliases = append(aliases, fn[1])
							break
						}
					}
					found = append(found, &test{testRef{strings.Join(aliases, " "), rel, i + 1}, aliases})
				} else if m := xcTest.FindStringSubmatch(line); m != nil {
					found = append(found, &test{testRef{m[1], rel, i + 1}, nil})
				}
			}
		}
	}
	return found
}

type law struct {
	File string `json:"file"`
	Law  string `json:"law"`
}

type proof struct {
	law
	Result string `json:"result"`
}

type requirement struct {
	id, name, file, body string
	line                 int
	relied               []string
	proved               []law
	planned, stated      bool
}

type row struct {
	ID     string    `json:"id"`
	Name   string    `json:"name"`
	File   string    `json:"file"`
	Line   int       `json:"line"`
	Status string    `json:"status"`
	Tests  []testRef `json:"tests"`
	Relied []string  `json:"relied"`
	Proved []proof   `json:"proved"`
	Body   string    `json:"body"`
}

const space = `\t\n\v\f\r \x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`
const ws = `[` + space + `]`

func jsSpace(r rune) bool {
	return r == ' ' || r >= '\t' && r <= '\r' || r == 0xa0 || r == 0x1680 ||
		r >= 0x2000 && r <= 0x200a || r == 0x2028 || r == 0x2029 || r == 0x202f || r == 0x205f || r == 0x3000 || r == 0xfeff
}

func trim(s string) string     { return strings.TrimFunc(s, jsSpace) }
func trimLeft(s string) string { return strings.TrimLeftFunc(s, jsSpace) }

var declaration = regexp.MustCompile(`^Requirement:` + ws + `+([A-Z][A-Z0-9]*-\d+)\b` + ws + `*(.*)$`)
var comment = regexp.MustCompile(`^` + ws + `*(?:#+|//+|/?\*+|--|\\\*|\(\*)` + ws + `?`)
var markdown = regexp.MustCompile(`^` + ws + `*[#>]*` + ws + `*`)
var heading = regexp.MustCompile(`^#{1,6}` + ws)
var closingComment = regexp.MustCompile(ws + `*\*/` + ws + `*$`)
var listBullet = regexp.MustCompile(`^[-*]` + ws + `+`)
var flag = regexp.MustCompile(`^(Planned|Stated)` + ws + `*($|[:.(])`)

func strip(line string, md bool) (string, bool) {
	re := comment
	if md {
		re = markdown
	}
	m := re.FindStringIndex(line)
	if m != nil {
		line = line[m[1]:]
	}
	return listBullet.ReplaceAllString(trim(closingComment.ReplaceAllString(line, "")), ""), md || m != nil
}

func declarations(rel, text string) []*requirement {
	md, py := strings.HasSuffix(rel, ".md"), strings.HasSuffix(rel, ".py")
	lines := strings.Split(text, "\n")
	var out []*requirement
	fenced := false
	for i, line := range lines {
		if md && strings.HasPrefix(trimLeft(line), "```") {
			fenced = !fenced
		}
		if fenced {
			continue
		}
		first, isComment := strip(line, md)
		m := declaration.FindStringSubmatch(first)
		if m == nil || !isComment && !py {
			continue
		}
		r := &requirement{id: m[1], name: trim(m[2]), file: rel, line: i + 1}
		var body strings.Builder
		body.WriteString(first)
		for _, next := range lines[i+1:] {
			b, nextComment := strip(next, md)
			if declaration.MatchString(b) || md && (heading.MatchString(next) || strings.HasPrefix(trimLeft(next), "```")) ||
				!md && isComment && !nextComment || !md && !isComment && (trim(next) == "" || strings.Contains(next, `"""`) || strings.Contains(next, `'''`)) {
				break
			}
			body.WriteByte('\n')
			body.WriteString(b)
			if v, ok := strings.CutPrefix(b, "Relied on:"); ok {
				if v := trim(strings.ReplaceAll(v, "`", "")); v != "" {
					r.relied = append(r.relied, v)
				}
			} else if v, ok := strings.CutPrefix(b, "Proved:"); ok {
				v = trim(strings.ReplaceAll(v, "`", ""))
				p := law{File: v}
				if bang := strings.LastIndexByte(v, '!'); bang >= 0 {
					p = law{trim(v[:bang]), trim(v[bang+1:])}
				}
				r.proved = append(r.proved, p)
			} else if m := flag.FindStringSubmatch(b); m != nil {
				r.planned = r.planned || m[1] == "Planned"
				r.stated = r.stated || m[1] == "Stated"
			}
		}
		r.body = trim(body.String())
		out = append(out, r)
	}
	return out
}

func (t tree) requirements(files []string) (map[string]*requirement, []*requirement, []problem) {
	known := make(map[string]*requirement)
	var ordered []*requirement
	var errors []problem
	for _, rel := range files {
		if !reqExt.MatchString(rel) || isTest(rel) {
			continue
		}
		text := t.read(rel)
		if !strings.Contains(text, "Requirement:") {
			continue
		}
		for _, r := range declarations(rel, text) {
			old := known[r.id]
			if old == nil {
				known[r.id] = r
				ordered = append(ordered, r)
			} else if strings.ToLower(old.name) == strings.ToLower(r.name) {
				old.relied = append(old.relied, r.relied...)
				old.proved = append(old.proved, r.proved...)
				old.planned = old.planned || r.planned
				old.stated = old.stated || r.stated
			} else {
				errors = append(errors, problem{"clash", fmt.Sprintf(`%s names two requirements: "%s" (%s:%d) and "%s" (%s:%d). Give the newer one the next free ID.`, r.id, old.name, old.file, old.line, r.name, r.file, r.line), edit(r.file, r.line)})
			}
		}
	}
	slices.SortStableFunc(ordered, func(a, b *requirement) int {
		pa, na, _ := strings.Cut(a.id, "-")
		pb, nb, _ := strings.Cut(b.id, "-")
		if pa != pb {
			return strings.Compare(pa, pb)
		}
		na, nb = strings.TrimLeft(na, "0"), strings.TrimLeft(nb, "0")
		if len(na) != len(nb) {
			return len(na) - len(nb)
		}
		return strings.Compare(na, nb)
	})
	return known, ordered, errors
}

var token = regexp.MustCompile(`([A-Z][A-Z0-9]*)[-_](\d+)`)

func alnum(b byte) bool { return b >= '0' && b <= '9' || b >= 'A' && b <= 'Z' || b >= 'a' && b <= 'z' }

func idsIn(s string, aliases bool) []string {
	var ids []string
	for _, m := range token.FindAllStringSubmatchIndex(s, -1) {
		if m[0] > 0 && alnum(s[m[0]-1]) || !aliases && s[m[3]] != '-' {
			continue
		}
		id := s[m[0]:m[1]]
		if s[m[3]] == '_' {
			id = s[m[2]:m[3]] + "-" + s[m[4]:m[5]]
		}
		ids = append(ids, id)
	}
	return ids
}

func (t tree) copiedFiles() (map[string]bool, error) {
	var lock struct {
		Files map[string]rawJSON `json:"files"`
	}
	if _, err := loadJSON(t.path("kitchen/jstack.lock"), &lock); err != nil {
		return nil, err
	}
	files := make(map[string]bool, len(lock.Files))
	for file := range lock.Files {
		if !strings.HasPrefix(file, "dashboard/") {
			file = "kitchen/" + file
		}
		files[file] = true
	}
	return files, nil
}

func (r *requirement) status(names map[string]*test, hits []*test, copied bool) (string, []*test, []problem) {
	where := fmt.Sprintf("%s:%d", r.file, r.line)
	fix := edit(r.file, r.line)
	var linked []*test
	var errors []problem
	for _, v := range r.relied {
		t := names[v]
		if t == nil {
			if name, ok := strings.CutPrefix(v, r.id+" "); ok {
				t = names[trim(name)]
			}
		}
		if t != nil {
			linked = append(linked, t)
		} else if !copied {
			errors = append(errors, problem{"missing", fmt.Sprintf(`%s (%s) is relied on by "%s", which is no test. Write the test, fix the name, or mark the block Planned.`, r.id, where, v), fix})
		}
	}
	if len(r.relied) != 0 {
		switch {
		case len(errors) == 0:
			return "ok", linked, nil
		case r.planned:
			return "planned", linked, nil
		default:
			return "missing", linked, errors
		}
	}
	if len(hits) != 0 {
		for _, t := range hits {
			errors = append(errors, problem{"unmarked", fmt.Sprintf(`%s (%s:%d) is named after %s, but %s (%s) has no "Relied on" line. Add "Relied on: %s %s" to its block.`, t.Name, t.File, t.Line, r.id, r.id, where, r.id, t.Name), fix})
		}
		return "unmarked", linked, errors
	}
	if r.planned {
		return "planned", linked, nil
	}
	if r.stated {
		return "stated", linked, nil
	}
	return "missing", linked, []problem{{"missing", fmt.Sprintf(`%s (%s) names no test. Add "Relied on: %s <test name>", or "Planned" (its test comes later), or "Stated" (no test can fail it).`, r.id, where, r.id), fix}}
}

func containsLaw(text, law string) bool {
	if law == "" {
		return false
	}
	word := func(b byte) bool { return alnum(b) || b == '_' || b == '.' }
	for from := 0; from < len(text); {
		i := strings.Index(text[from:], law)
		if i == -1 {
			break
		}
		i += from
		end := i + len(law)
		if (i == 0 || !word(text[i-1])) && (end == len(text) || !word(text[end])) {
			return true
		}
		from = i + 1
	}
	return false
}

func (t tree) proofs(r *requirement, files []string, results map[string]rawJSON) ([]proof, []problem) {
	var proofs []proof
	var errors []problem
	for _, p := range r.proved {
		found, ends := "", 0
		for _, f := range files {
			if f == p.File {
				found, ends = f, 1
				break
			}
			if strings.HasSuffix(f, "/"+p.File) {
				found, ends = f, ends+1
			}
		}
		if ends != 1 {
			found = ""
		}
		result := "unknown"
		if found != "" {
			var last string
			if decode(results[found+"!"+p.Law], &last) == nil && (last == "proved" || last == "failed") {
				result = last
			}
		}
		proofs = append(proofs, proof{p, result})
		say := func(code, why, fix string) {
			errors = append(errors, problem{code, fmt.Sprintf("%s (%s:%d) is proved by %s!%s, %s", r.id, r.file, r.line, p.File, p.Law, why), fix})
		}
		switch {
		case found == "":
			why := "but no " + p.File + " is in the repo."
			if ends > 0 {
				why = fmt.Sprintf("but %d files end with %s: give its path from the repo root.", ends, p.File)
			}
			say("no-proof", why, edit(r.file, r.line))
		case !containsLaw(t.read(found), p.Law):
			name := p.Law
			if name == "" {
				name = "law"
			}
			say("no-proof", "but "+found+" holds no "+name+".", edit(found, 1))
		case result == "failed":
			say("proof-failed", "and the last proof run failed it. Fix the code or the law, then prove it again.", edit(found, 1))
		}
	}
	return proofs, errors
}

func (t tree) rows(reqs []*requirement, files []string, copied map[string]bool, results map[string]rawJSON) ([]row, []problem) {
	names := make(map[string]*test)
	hits := make(map[string][]*test)
	for _, f := range t.tests(files) {
		index := func(n string) {
			if names[n] == nil {
				names[n] = f
			}
			for _, id := range idsIn(n, true) {
				list := hits[id]
				if len(list) == 0 || list[len(list)-1] != f {
					hits[id] = append(list, f)
				}
			}
		}
		index(f.Name)
		for _, n := range f.aliases {
			index(n)
		}
	}
	rows := make([]row, 0, len(reqs))
	var errors []problem
	for _, r := range reqs {
		status, linked, errs := r.status(names, hits[r.id], copied[r.file])
		proved, proofErrors := t.proofs(r, files, results)
		errors = append(errors, errs...)
		errors = append(errors, proofErrors...)
		seen := make(map[*test]bool)
		var refs []testRef
		for _, list := range [][]*test{linked, hits[r.id]} {
			for _, f := range list {
				if !seen[f] {
					seen[f] = true
					refs = append(refs, f.testRef)
				}
			}
		}
		rows = append(rows, row{r.id, r.name, r.file, r.line, status, refs, r.relied, proved, r.body})
	}
	return rows, errors
}
