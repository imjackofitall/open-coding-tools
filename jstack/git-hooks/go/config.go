package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

type rules struct {
	privatePaths, emails, runtimeExceptions, dependencyExceptions []string
}

var policyTables = regexp.MustCompile(`(?m)^` + jsSpace + `*\[` + jsSpace + `*(paths|git)` + jsSpace + `*\]`)

func (g gate) kitchenRules() (rules, error) {
	var out rules
	file := filepath.Join(g.main, "kitchen.config")
	text, err := os.ReadFile(file)
	if os.IsNotExist(err) && g.main != g.root {
		file = filepath.Join(g.root, "kitchen.config")
		text, err = os.ReadFile(file)
	}
	if os.IsNotExist(err) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if !policyTables.Match(text) {
		return out, nil
	}
	if g.core == "" {
		return out, fmt.Errorf("there is no dashboard/core/config.ts beside %s to read %s with. Run jstack sync.", g.top, file)
	}
	doc, err := parseConfig(string(text))
	if err != nil {
		return out, err
	}
	repoPath := func(s string) bool { return strings.Trim(s, "./") != "" }
	for _, field := range []struct {
		table, key, example string
		valid               func(string) bool
		next                *[]string
	}{
		{"paths", "private", `["work/", "kitchen.config"]`, repoPath, &out.privatePaths},
		{"git", "emails", `["you@example.com"]`, func(s string) bool { return strings.Contains(s, "@") }, &out.emails},
		{"git", "runtime_exceptions", `["tools/legacy.py"]`, repoPath, &out.runtimeExceptions},
		{"git", "dependency_exceptions", `["package-name"]`, func(s string) bool { return trim(s) != "" }, &out.dependencyExceptions},
	} {
		t, _ := doc[field.table].(table)
		v, ok := t[field.key]
		if !ok {
			continue
		}
		bad := func() error {
			return fmt.Errorf("%s: [%s] %s must be a list like %s", file, field.table, field.key, field.example)
		}
		list, ok := v.([]any)
		if !ok {
			return rules{}, bad()
		}
		for _, value := range list {
			s, ok := value.(string)
			if !ok || !field.valid(s) {
				return rules{}, bad()
			}
			if field.key == "emails" {
				s = strings.ToLower(s)
			}
			*field.next = append(*field.next, s)
		}
	}
	return out, nil
}

// Match the dashboard's config grammar, including errors outside the policy tables.
type table map[string]any
type configError struct{ error }
type configReader struct {
	s string
	i int
}

var bareKey = regexp.MustCompile(`^[A-Za-z0-9_-]+`)
var basicString = regexp.MustCompile(`^"(?:[^"\\\n]|\\[^\r\n\x{2028}\x{2029}])*"`)
var stringEscape = regexp.MustCompile(`\\(?s:.)|["\t\n\r]`)
var continuedLine = regexp.MustCompile(`\\[ \t]*\r?\n[ \t\r\n]*`)
var scalarValue = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}:\d{2}(?:\.\d+)?|true|false|[+-]?(?:inf|nan)|0x[0-9A-Fa-f_]+|0o[0-7_]+|0b[01_]+|[+-]?\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)(?:[\s,\]}#]|$)`)

func (p *configReader) fail(why string) {
	panic(configError{fmt.Errorf("line %d: %s", strings.Count(p.s[:min(p.i, len(p.s))], "\n")+1, why)})
}

func (p *configReader) peek() byte {
	if p.i >= len(p.s) {
		return 0
	}
	return p.s[p.i]
}

func (p *configReader) eat(s string) bool {
	if p.i <= len(p.s) && strings.HasPrefix(p.s[p.i:], s) {
		p.i += len(s)
		return true
	}
	return false
}

func (p *configReader) expect(s string) {
	if !p.eat(s) {
		p.fail("expected " + s)
	}
}

func (p *configReader) ws() {
	for p.peek() == ' ' || p.peek() == '\t' {
		p.i++
	}
}

func (p *configReader) note() {
	if p.peek() == '#' {
		for p.i < len(p.s) && p.peek() != '\n' {
			p.i++
		}
	}
}

func (p *configReader) blank() {
	for {
		p.ws()
		p.note()
		if !p.eat("\n") && !p.eat("\r\n") {
			return
		}
	}
}

func (p *configReader) eol() {
	p.ws()
	p.note()
	p.eat("\r")
	if p.i < len(p.s) {
		if !p.eat("\n") {
			p.fail("expected the end of the line")
		}
	}
}

func (p *configReader) match(re *regexp.Regexp, why string) string {
	m := re.FindStringSubmatch(p.s[p.i:])
	if m == nil {
		p.fail(why)
	}
	v := m[len(m)-1]
	p.i += len(v)
	return v
}

func (p *configReader) basic(s string) string {
	body := stringEscape.ReplaceAllStringFunc(s, func(s string) string {
		if len(s) == 1 {
			return strconvEscape(s[0])
		}
		return s
	})
	var v string
	if json.Unmarshal([]byte(`"`+body+`"`), &v) != nil {
		p.fail("a string escape the reader does not know")
	}
	return v
}

func strconvEscape(b byte) string {
	switch b {
	case '"':
		return `\"`
	case '\t':
		return `\t`
	case '\n':
		return `\n`
	default:
		return `\r`
	}
}

func (p *configReader) str() string {
	q := string(p.peek())
	triple := q + q + q
	if p.eat(triple) {
		if !p.eat("\n") {
			p.eat("\r\n")
		}
		end := strings.Index(p.s[p.i:], triple)
		if end < 0 {
			p.fail("a string that never ends")
		}
		start := p.i
		p.i += end + 3
		for p.eat(q) {
		}
		v := p.s[start:start+end] + p.s[start+end+3:p.i]
		if q == "'" {
			return v
		}
		return p.basic(continuedLine.ReplaceAllString(v, ""))
	}
	if q == "'" {
		end := strings.IndexByte(p.s[p.i+1:], '\'')
		if end < 0 || strings.ContainsRune(p.s[p.i+1:p.i+1+end], '\n') {
			p.fail("a string that never ends")
		}
		v := p.s[p.i+1 : p.i+1+end]
		p.i += end + 2
		return v
	}
	v := p.match(basicString, "a string that never ends")
	return p.basic(v[1 : len(v)-1])
}

func (p *configReader) keys() []string {
	var keys []string
	for {
		var k string
		if p.peek() == '"' || p.peek() == '\'' {
			k = p.str()
		} else {
			k = p.match(bareKey, "expected a key")
		}
		keys = append(keys, k)
		p.ws()
		if !p.eat(".") {
			return keys
		}
		p.ws()
	}
}

func (p *configReader) dig(t table, path []string) table {
	for _, k := range path {
		v, ok := t[k]
		if !ok {
			v = table{}
			t[k] = v
		}
		if list, ok := v.([]any); ok && len(list) > 0 {
			v = list[len(list)-1]
		}
		if t, ok = v.(table); !ok {
			p.fail(k + " is not a table")
		}
	}
	return t
}

func (p *configReader) put(t table, path []string, v any) {
	parent := p.dig(t, path[:len(path)-1])
	key := path[len(path)-1]
	if _, ok := parent[key]; ok {
		p.fail(strings.Join(path, ".") + " is set twice")
	}
	parent[key] = v
}

func (p *configReader) entry(t table) {
	path := p.keys()
	p.expect("=")
	p.ws()
	p.put(t, path, p.value())
}

func (p *configReader) value() any {
	switch p.peek() {
	case '"', '\'':
		return p.str()
	case '[':
		p.i++
		var list []any
		for {
			p.blank()
			if p.eat("]") {
				return list
			}
			list = append(list, p.value())
			p.blank()
			if !p.eat(",") {
				p.expect("]")
				return list
			}
		}
	case '{':
		p.i++
		t := table{}
		p.ws()
		if p.eat("}") {
			return t
		}
		for {
			p.ws()
			p.entry(t)
			p.ws()
			if !p.eat(",") {
				p.expect("}")
				return t
			}
		}
	default:
		return p.match(scalarValue, "a value the reader does not know")
	}
}

func parseConfig(text string) (doc table, err error) {
	defer func() {
		if e := recover(); e != nil {
			if bad, ok := e.(configError); ok {
				doc, err = nil, bad.error
			} else {
				panic(e)
			}
		}
	}()
	p := configReader{s: text}
	doc = table{}
	current := doc
	for {
		p.blank()
		if p.i >= len(p.s) {
			return doc, nil
		}
		if p.eat("[[") {
			p.ws()
			path := p.keys()
			p.expect("]]")
			parent := p.dig(doc, path[:len(path)-1])
			key := path[len(path)-1]
			var list []any
			if v, has := parent[key]; has {
				var ok bool
				if list, ok = v.([]any); !ok {
					p.fail(strings.Join(path, ".") + " is not an array of tables")
				}
			}
			current = table{}
			parent[key] = append(list, current)
		} else if p.eat("[") {
			p.ws()
			path := p.keys()
			p.expect("]")
			current = p.dig(doc, path)
		} else {
			p.entry(current)
		}
		p.eol()
	}
}
