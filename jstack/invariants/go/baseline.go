package main

import (
	"bytes"
	legacy "encoding/json"
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"errors"
	"fmt"
	"os"
	"regexp"
	"regexp/syntax"
	"slices"
	"strconv"
	"strings"
)

type rawJSON = jsontext.Value

// The entry order of checks drives diagnostics and survives a tighten write.
// Maps alone lose that order, even when marshalled deterministically.
type field[T any] struct {
	key   string
	value T
}

type object[T any] []field[T]

func (o *object[T]) UnmarshalJSONFrom(d *jsontext.Decoder) error {
	if d.PeekKind() == 'n' {
		_, err := d.ReadToken()
		return err
	}
	start, err := d.ReadToken()
	if err != nil {
		return err
	}
	if start.Kind() != '{' {
		return fmt.Errorf("expected a JSON object")
	}
	*o = make(object[T], 0)
	keys := make(map[string]int)
	var numeric bool
	for d.PeekKind() != '}' {
		key, err := d.ReadToken()
		if err != nil {
			return err
		}
		name := key.String()
		var value T
		if err := json.UnmarshalDecode(d, &value); err != nil {
			return err
		}
		if i, ok := keys[name]; ok {
			(*o)[i].value = value
		} else {
			keys[name] = len(*o)
			*o = append(*o, field[T]{name, value})
			numeric = numeric || jsIndex(name) != noIndex
		}
	}
	_, err = d.ReadToken()
	if numeric {
		orderKeys(*o)
	}
	return err
}

func (o object[T]) MarshalJSONTo(e *jsontext.Encoder) error {
	if err := e.WriteToken(jsontext.BeginObject); err != nil {
		return err
	}
	for _, f := range o {
		if err := e.WriteToken(jsontext.String(f.key)); err != nil {
			return err
		}
		if err := json.MarshalEncode(e, f.value); err != nil {
			return err
		}
	}
	return e.WriteToken(jsontext.EndObject)
}

func (o object[T]) get(key string) (value T) {
	for _, f := range o {
		if f.key == key {
			return f.value
		}
	}
	return value
}

func (o *object[T]) set(key string, value T) {
	for i := range *o {
		if (*o)[i].key == key {
			(*o)[i].value = value
			return
		}
	}
	*o = append(*o, field[T]{key, value})
}

const noIndex = 1<<32 - 1

func jsIndex(s string) uint64 {
	if len(s) == 0 || s[0] < '0' || s[0] > '9' || len(s) > 1 && s[0] == '0' {
		return noIndex
	}
	n, err := strconv.ParseUint(s, 10, 32)
	if err != nil {
		return noIndex
	}
	return n
}

func orderKeys[T any](o object[T]) {
	slices.SortStableFunc(o, func(a, b field[T]) int { return int(int64(jsIndex(a.key)) - int64(jsIndex(b.key))) })
}

func decode(data []byte, out any) error {
	if len(data) == 0 {
		return nil
	}
	return json.Unmarshal(data, out, jsontext.AllowDuplicateNames(true))
}

func loadJSON(file string, out any) (bool, error) {
	data, err := os.ReadFile(file)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !legacy.Valid(data) {
		return true, invalidJSON(data)
	}
	return true, decode(data, out)
}

var identifier = regexp.MustCompile(`^[A-Za-z_$][\w$]*`)

// Keep the useful Bun diagnostics for bad input, not a Go decoder stack trace.
func invalidJSON(data []byte) error {
	var value legacy.RawMessage
	var syntaxErr *legacy.SyntaxError
	err := legacy.Unmarshal(data, &value)
	if !errors.As(err, &syntaxErr) {
		return err
	}
	d := legacy.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	var last, prev legacy.Token
	var stack []legacy.Delim
	for {
		t, err := d.Token()
		if err != nil {
			break
		}
		prev, last = last, t
		switch t {
		case legacy.Delim('{'), legacy.Delim('['):
			stack = append(stack, t.(legacy.Delim))
		case legacy.Delim('}'), legacy.Delim(']'):
			stack = stack[:len(stack)-1]
		}
	}
	at := min(int(d.InputOffset()), len(data))
	rest := strings.TrimSpace(string(data[at:]))
	message := "Unexpected EOF"
	if len(stack) > 0 && stack[len(stack)-1] == '{' {
		message = "Expected '}'"
		if strings.HasPrefix(rest, ",") && last != legacy.Delim('{') || strings.Contains(syntaxErr.Error(), "looking for beginning of object key string") && last != legacy.Delim('{') {
			message = "Property name must be a string literal"
		} else if strings.HasPrefix(rest, ":") || strings.HasSuffix(strings.TrimSpace(string(data)), ":") {
			message = "Unexpected EOF"
		} else if strings.Contains(syntaxErr.Error(), "after object key") || rest == "" && prev == legacy.Delim('{') {
			message = "Expected ':' before value in object property definition"
		}
	} else if len(stack) > 0 {
		switch {
		case rest == "" && last != legacy.Delim('['):
			message = "Expected ']'"
		case strings.HasPrefix(rest, ",]"):
			message = "Unexpected comma at the end of array expression"
		case rest != "" && !strings.HasPrefix(rest, ","):
			message = "Expected ']'"
		}
	} else if at != 0 {
		message = "Unable to parse JSON string"
	} else if id := identifier.FindString(rest); id != "" {
		message = fmt.Sprintf("Unexpected identifier %q", id)
	} else if strings.HasPrefix(rest, `"`) && strings.Contains(syntaxErr.Error(), "unexpected end") {
		message = "Unterminated string"
	} else if rest != "" {
		message = fmt.Sprintf("Unrecognized token '%c'", []rune(rest)[0])
	}
	return fmt.Errorf("JSON Parse error: %s", message)
}

type checkSpec struct {
	Why     string   `json:"why"`
	Pattern string   `json:"pattern"`
	Files   []string `json:"files"`
}

type check struct {
	name, why string
	pattern   *regexp.Regexp
	globs     []*regexp.Regexp
	counts    object[matchCount]
}

var testGlobs = []string{"test_*.py", "*/test_*.py", "*_test.py", "*_test.go", "*.test.*", "*.spec.*", "test/*", "*/test/*", "tests/*", "*/tests/*", "*/__tests__/*", "*Tests/*"}
var codeGlobs = []string{"*.py", "*.js", "*.mjs", "*.cjs", "*.ts", "*.tsx", "*.jsx", "*.swift", "*.go", "*.rs", "*.sh"}
var defaultChecks = object[checkSpec]{
	{"skipped-test", checkSpec{
		"A skipped or focused test passes having checked nothing. Fix it or delete it, and name the requirement it held.",
		`\b(?:it|test|describe)\.(?:skip|only|todo)\(|\bx(?:it|describe)\(|@(?:unittest\.skip|pytest\.mark\.skip)\b|\.disabled\(`,
		testGlobs,
	}},
	{"silenced-check", checkSpec{
		"A silenced lint or type error is a bandaid: fix what it flags. If the tool is wrong there, the chef raises its count.",
		`eslint-disable|biome-ignore|@ts-(?:ignore|nocheck|expect-error)|#\s*noqa\b|#\s*type:\s*ignore|#\s*pragma:\s*no cover|swiftlint:disable|//\s*nolint\b|#!?\[allow\(|shellcheck disable`,
		codeGlobs,
	}},
}

func glob(s string) *regexp.Regexp {
	parts := strings.Split(s, "*")
	for i := range parts {
		parts[i] = regexp.QuoteMeta(parts[i])
	}
	return regexp.MustCompile("^" + strings.Join(parts, `[^\r\n\x{2028}\x{2029}]*`) + "$")
}

func baselineChecks(baseline object[rawJSON]) ([]check, object[object[int]], error) {
	var specs object[rawJSON]
	if err := decode(baseline.get("checks"), &specs); err != nil {
		return nil, nil, err
	}
	merged := object[*checkSpec]{{defaultChecks[0].key, &defaultChecks[0].value}, {defaultChecks[1].key, &defaultChecks[1].value}}
	for _, f := range specs {
		var fields struct {
			Why     *string  `json:"why"`
			Pattern *string  `json:"pattern"`
			Files   []string `json:"files"`
		}
		if string(f.value) == "null" {
			merged.set(f.key, nil)
			continue
		}
		if err := decode(f.value, &fields); err != nil || fields.Why == nil || fields.Pattern == nil || fields.Files == nil {
			return nil, nil, fmt.Errorf("check %s needs why, pattern and files", f.key)
		}
		merged.set(f.key, &checkSpec{*fields.Why, *fields.Pattern, fields.Files})
	}
	orderKeys(merged)
	var checks []check
	for _, f := range merged {
		if f.value == nil {
			continue
		}
		re, err := regexp.Compile("(?m)" + f.value.Pattern)
		if err != nil {
			var patternErr *syntax.Error
			if errors.As(err, &patternErr) {
				switch patternErr.Code {
				case syntax.ErrMissingBracket:
					return nil, nil, fmt.Errorf("Invalid regular expression: missing terminating ] for character class")
				case syntax.ErrMissingParen:
					return nil, nil, fmt.Errorf("Invalid regular expression: missing )")
				}
			}
			return nil, nil, fmt.Errorf("check %s: %w", f.key, err)
		}
		c := check{name: f.key, why: f.value.Why, pattern: re}
		for _, pattern := range f.value.Files {
			c.globs = append(c.globs, glob(pattern))
		}
		checks = append(checks, c)
	}
	var base object[object[int]]
	if err := decode(baseline.get("sources"), &base); err != nil {
		return nil, nil, err
	}
	return checks, base, nil
}

type matchCount struct{ count, line int }

func (t tree) countSources(checks []check, files []string, copied map[string]bool) {
	own := t.area + "/invariants/"
	for i := range checks {
		c := &checks[i]
		var numeric bool
		for _, rel := range files {
			if copied[rel] || strings.HasPrefix(rel, own) || !slices.ContainsFunc(c.globs, func(re *regexp.Regexp) bool { return re.MatchString(rel) }) {
				continue
			}
			text := t.read(rel)
			if matches := c.pattern.FindAllStringIndex(text, -1); len(matches) != 0 {
				c.counts = append(c.counts, field[matchCount]{rel, matchCount{len(matches), lineAt(text, matches[0][0])}})
				numeric = numeric || jsIndex(rel) != noIndex
			}
		}
		if numeric {
			orderKeys(c.counts)
		}
	}
}

type sourceFile struct {
	File     string `json:"file"`
	Count    int    `json:"count"`
	Baseline int    `json:"baseline"`
}

type checkReport struct {
	Name  string       `json:"name"`
	Why   string       `json:"why"`
	Files []sourceFile `json:"files"`
}

func (t tree) sourceReport(checks []check, base object[object[int]], where string) ([]checkReport, []problem, []string) {
	var report []checkReport
	var errors []problem
	var loose []string
	for _, c := range checks {
		b := base.get(c.name)
		files := make(map[string]sourceFile, len(b)+len(c.counts))
		for _, f := range b {
			files[f.key] = sourceFile{File: f.key, Baseline: f.value}
		}
		for _, f := range c.counts {
			b := files[f.key].Baseline
			n := f.value.count
			if n > b {
				errors = append(errors, problem{"over-baseline", fmt.Sprintf("%s: %s has %d, baseline %d. %s (Code moved, not added? Move its count in %s.)", c.name, f.key, n, b, c.why, where), edit(f.key, f.value.line)})
			}
			files[f.key] = sourceFile{f.key, n, b}
		}
		for _, f := range b {
			if n := files[f.key].Count; n < f.value {
				loose = append(loose, fmt.Sprintf("%s: %s is down to %d from %d", c.name, f.key, n, f.value))
			}
		}
		r := checkReport{Name: c.name, Why: c.why}
		for _, f := range files {
			r.Files = append(r.Files, f)
		}
		slices.SortFunc(r.Files, func(a, b sourceFile) int { return pathOrder(a.File, b.File) })
		report = append(report, r)
	}
	return report, errors, loose
}

func tighten(file string, baseline object[rawJSON], base object[object[int]], checks []check) ([]string, error) {
	var said []string
	for _, c := range checks {
		old := base.get(c.name)
		var tightened object[int]
		if old == nil {
			for _, f := range c.counts {
				tightened = append(tightened, field[int]{f.key, f.value.count})
			}
			said = append(said, fmt.Sprintf("seeded %s: %d files", c.name, len(tightened)))
		} else {
			current := make(map[string]int, len(c.counts))
			for _, f := range c.counts {
				current[f.key] = f.value.count
			}
			for _, f := range old {
				if n := current[f.key]; n != 0 {
					tightened = append(tightened, field[int]{f.key, min(f.value, n)})
				}
			}
		}
		base.set(c.name, tightened)
	}
	orderKeys(base)
	data, err := json.Marshal(base)
	if err != nil {
		return nil, err
	}
	baseline.set("sources", data)
	data, err = json.Marshal(baseline, jsontext.WithIndent(" "), jsontext.CanonicalizeRawInts(true), jsontext.CanonicalizeRawFloats(true))
	if err != nil {
		return nil, err
	}
	return said, os.WriteFile(file, append(data, '\n'), 0666)
}
