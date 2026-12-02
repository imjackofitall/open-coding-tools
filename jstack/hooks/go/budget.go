package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"slices"
	"strings"
	"unicode"
)

const gh = `(^|[[:space:]/;&|(` + "`" + `])gh[[:space:]]([^;&|]*[[:space:]])?`

var (
	workflowRun = rx(gh + `workflow[[:space:]]+run([[:space:]]|$)|/dispatches([^[:alnum:]_-]|$)`)
	runRerun    = rx(gh + `run[[:space:]]+rerun([[:space:]]|$)|/actions/(runs|jobs)/[^[:space:]]*/rerun`)
	hostedMac   = rx(`(?i)macos-(latest|[0-9]+)`)
)

func paid(e event) string {
	if e.readOnly() {
		return ""
	}
	var actions []string
	var conf string
	var budgets table
	load := func() {
		common, _ := exec.Command("git", "-C", e.root, "rev-parse", "--path-format=absolute", "--git-common-dir").Output()
		dir := e.root
		if p := text(string(common)); p != "" {
			dir = p
			if n := strings.LastIndexByte(p, '/'); n >= 0 {
				dir = p[:n]
			}
		}
		conf = dir + "/kitchen.config"
		if regular(conf) {
			body, err := os.ReadFile(conf)
			if err == nil {
				budgets = parseBudget(string(body))
			}
		}
	}
	switch {
	case e.lower == "bash":
		if e.cmd == "" {
			return ""
		}
		load()
		if hit(workflowRun, e.cmd) != "" {
			actions = append(actions, "workflow-run")
		}
		if hit(runRerun, e.cmd) != "" {
			actions = append(actions, "run-rerun")
		}
		lower := asciiLower(e.cmd)
		if strings.Contains(lower, ".github/workflows") && hostedMac.MatchString(e.cmd) {
			actions = append(actions, "hosted-macos")
		}
		for _, c := range budgetLines(budgets, "cloud_agent_commands") {
			if strings.Contains(lower, asciiLower(c)) {
				actions = append(actions, "cloud-agent")
				break
			}
		}
	case e.fileTool():
		file := e.file("file_path", "path", "notebook_path")
		lower := asciiLower(file)
		if !strings.Contains(lower, "/.github/workflows/") && !strings.HasPrefix(lower, ".github/workflows/") {
			return ""
		}
		var before string
		if e.lower == "write" {
			if p := abs(e.cwd, file); regular(p) {
				body, _ := os.ReadFile(p)
				before = string(body)
			}
		} else {
			before = e.fragments("old_string")
		}
		after := e.fragments("content", "new_string")
		if len(hostedMac.FindAllStringIndex(after, -1)) <= len(hostedMac.FindAllStringIndex(before, -1)) {
			return ""
		}
		actions = append(actions, "hosted-macos")
		load()
	default:
		return noUnknown(e, "no-paid-route")
	}
	if len(actions) == 0 {
		return ""
	}
	approved := budgetLines(budgets, "paid_routes_approved")
	for _, a := range actions {
		if slices.Contains(approved, a) {
			continue
		}
		var why string
		switch a {
		case "hosted-macos":
			why = "Hosted macOS costs about ten times Linux. Use the kitchen's own Macs: runs-on: [self-hosted, macOS]. To read a workflow, use the Read or Grep tool."
		case "cloud-agent":
			why = "Cloud agents are a paid route."
		default:
			why = "A hosted run spends the account's shared Actions allowance. Run the check locally, or read results with the kitchen's ci-status knife."
		}
		return "Blocked: '" + a + "' starts a paid run, and kitchen.config (" + conf + ") does not list it in [budgets] paid_routes_approved.\n" + why + "\nApproving it is the chef's call. Stop and ask; do not route around this through another command."
	}
	return ""
}

type table map[string]any

type budgetParser struct {
	s string
	i int
}

type invalidBudget struct{}

var (
	bareKey      = rx(`^[A-Za-z0-9_-]+`)
	basicString  = rx(`^"(([^"\\\n]|\\.)*)"`)
	continuation = rx(`\\[ \t]*\r?\n[ \t\r\n]*`)
	scalar       = rx(`^(\d{4}-\d{2}-\d{2}([Tt ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?([Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}(:\d{2}(\.\d+)?)?|true|false|[+-]?(inf|nan)|0x[0-9A-Fa-f_]+|0o[0-7_]+|0b[01_]+|[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d[\d_]*)?)([[:space:]\p{Z}\x{feff},\]}#]|$)`)
)

func (p *budgetParser) rest() string { return p.s[p.i:] }
func (p *budgetParser) peek() byte {
	if p.i < len(p.s) {
		return p.s[p.i]
	}
	return 0
}
func (p *budgetParser) take(s string) bool {
	if !strings.HasPrefix(p.rest(), s) {
		return false
	}
	p.i += len(s)
	return true
}
func (p *budgetParser) expect(s string) {
	if !p.take(s) {
		panic(invalidBudget{})
	}
}
func (p *budgetParser) ws() {
	for p.peek() == ' ' || p.peek() == '\t' {
		p.i++
	}
}
func (p *budgetParser) comment() {
	if p.peek() == '#' {
		for p.i < len(p.s) && p.peek() != '\n' {
			p.i++
		}
	}
}
func (p *budgetParser) blank() {
	for {
		p.ws()
		p.comment()
		if !p.take("\n") && !p.take("\r\n") {
			return
		}
	}
}
func decodeBasic(s string) string {
	s = strings.NewReplacer("\t", `\t`, "\n", `\n`, "\r", `\r`).Replace(s)
	var v string
	if json.Unmarshal([]byte(`"`+s+`"`), &v) != nil {
		panic(invalidBudget{})
	}
	return v
}
func (p *budgetParser) str() string {
	q := p.peek()
	quote := string(q)
	triple := strings.Repeat(quote, 3)
	if p.take(triple) {
		if !p.take("\n") {
			p.take("\r\n")
		}
		end := strings.Index(p.rest(), triple)
		if end < 0 {
			panic(invalidBudget{})
		}
		start := p.i
		p.i += end + 3
		for p.peek() == q {
			p.i++
		}
		v := p.s[start:start+end] + p.s[start+end+3:p.i]
		if q == '\'' {
			return v
		}
		return decodeBasic(continuation.ReplaceAllString(v, ""))
	}
	if q == '\'' {
		p.i++
		end := strings.IndexByte(p.rest(), q)
		if end < 0 || strings.Contains(p.rest()[:end], "\n") {
			panic(invalidBudget{})
		}
		v := p.rest()[:end]
		p.i += end + 1
		return v
	}
	m := basicString.FindStringSubmatch(p.rest())
	if m == nil {
		panic(invalidBudget{})
	}
	p.i += len(m[0])
	return decodeBasic(m[1])
}
func (p *budgetParser) keys() []string {
	var path []string
	for {
		if p.peek() == '"' || p.peek() == '\'' {
			path = append(path, p.str())
		} else {
			key := bareKey.FindString(p.rest())
			if key == "" {
				panic(invalidBudget{})
			}
			p.i += len(key)
			path = append(path, key)
		}
		p.ws()
		if !p.take(".") {
			return path
		}
		p.ws()
	}
}
func dig(t table, path []string) table {
	for _, k := range path {
		v, ok := t[k]
		if !ok {
			v = table{}
			t[k] = v
		}
		if a, ok := v.([]any); ok {
			if len(a) == 0 {
				panic(invalidBudget{})
			}
			v = a[len(a)-1]
		}
		t, ok = v.(table)
		if !ok {
			panic(invalidBudget{})
		}
	}
	return t
}
func (p *budgetParser) put(t table) {
	path := p.keys()
	p.expect("=")
	p.ws()
	v := p.value()
	t = dig(t, path[:len(path)-1])
	key := path[len(path)-1]
	if _, exists := t[key]; exists {
		panic(invalidBudget{})
	}
	t[key] = v
}
func (p *budgetParser) value() any {
	switch p.peek() {
	case '"', '\'':
		return p.str()
	case '[':
		p.i++
		var a []any
		for {
			p.blank()
			if p.take("]") {
				return a
			}
			a = append(a, p.value())
			p.blank()
			if !p.take(",") {
				p.expect("]")
				return a
			}
		}
	case '{':
		p.i++
		t := table{}
		p.ws()
		if p.take("}") {
			return t
		}
		for {
			p.ws()
			p.put(t)
			p.ws()
			if !p.take(",") {
				p.expect("}")
				return t
			}
		}
	default:
		m := scalar.FindStringSubmatchIndex(p.rest())
		if m == nil {
			panic(invalidBudget{})
		}
		v := p.rest()[:m[3]]
		p.i += len(v)
		return v
	}
}

// This is the shipped gate's config grammar, not a general TOML parser.
// Unreadable or malformed config grants no approval, even outside [budgets].
func parseBudget(s string) (budgets table) {
	defer func() {
		if r := recover(); r != nil {
			if _, ok := r.(invalidBudget); !ok {
				panic(r)
			}
			budgets = nil
		}
	}()
	p := budgetParser{s: s}
	doc := table{}
	t := doc
	for {
		p.blank()
		if p.i == len(p.s) {
			break
		}
		switch {
		case p.take("[["):
			p.ws()
			path := p.keys()
			p.expect("]]")
			parent := dig(doc, path[:len(path)-1])
			key := path[len(path)-1]
			var a []any
			if v, ok := parent[key]; ok {
				a, ok = v.([]any)
				if !ok {
					panic(invalidBudget{})
				}
			}
			t = table{}
			parent[key] = append(a, t)
		case p.take("["):
			p.ws()
			path := p.keys()
			p.expect("]")
			t = dig(doc, path)
		default:
			p.put(t)
		}
		p.ws()
		p.comment()
		p.take("\r")
		if p.i < len(p.s) {
			p.expect("\n")
		}
	}
	budgets, _ = doc["budgets"].(table)
	return budgets
}

func budgetLines(t table, key string) []string {
	var lines []string
	for _, v := range list(t[key]) {
		if entry, ok := v.(table); ok {
			v = entry["action"]
		}
		if s, ok := v.(string); ok {
			s = strings.TrimFunc(s, func(r rune) bool { return unicode.IsSpace(r) || r == '\ufeff' })
			if s != "" {
				lines = append(lines, strings.Split(text(s), "\n")...)
			}
		}
	}
	return lines
}
