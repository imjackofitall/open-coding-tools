package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/big"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
)

type ordersMap struct {
	keys   []string
	values map[string]any
}

func (m *ordersMap) put(key string, v any) bool {
	if m.values == nil {
		m.values = make(map[string]any)
	}
	if _, exists := m.values[key]; exists {
		return false
	}
	m.keys = append(m.keys, key)
	m.values[key] = v
	return true
}

func (m ordersMap) get(key string) any { return m.values[key] }

func (m ordersMap) MarshalJSON() ([]byte, error) { return json.Marshal(m.values) }

func ordersSpace(r rune) bool {
	return strings.ContainsRune(" \t\n\r\v\f\u00a0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff", r) || (r >= 0x2000 && r <= 0x200a)
}

func ordersTrim(s string) string      { return strings.TrimFunc(s, ordersSpace) }
func ordersTrimRight(s string) string { return strings.TrimRightFunc(s, ordersSpace) }

var ordersDecimal = regexp.MustCompile(`^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$`)

func ordersRadix(s string) float64 {
	if n, ok := new(big.Int).SetString(s, 0); ok && !strings.ContainsRune(s, '_') {
		f, _ := n.Float64()
		return f
	}
	return math.NaN()
}

func ordersNumber(s string) float64 {
	s = ordersTrim(s)
	switch s {
	case "":
		return 0
	case "Infinity", "+Infinity":
		return math.Inf(1)
	case "-Infinity":
		return math.Inf(-1)
	}
	if len(s) > 2 && s[0] == '0' && strings.ContainsRune("xXoObB", rune(s[1])) {
		return ordersRadix(s)
	}
	if ordersDecimal.MatchString(s) {
		n, _ := strconv.ParseFloat(s, 64)
		if n == 0 {
			return 0
		}
		return n
	}
	return math.NaN()
}

func ordersNumberText(n float64) string {
	switch {
	case n == 0:
		return "0"
	case math.IsInf(n, 1):
		return "Infinity"
	case math.IsInf(n, -1):
		return "-Infinity"
	case math.IsNaN(n):
		return "NaN"
	case math.Abs(n) >= 1e-6 && math.Abs(n) < 1e21:
		return strconv.FormatFloat(n, 'f', -1, 64)
	default:
		return strings.ReplaceAll(strconv.FormatFloat(n, 'e', -1, 64), "e-0", "e-")
	}
}

func ordersTruth(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case string:
		return x != ""
	case float64:
		return x != 0 && !math.IsNaN(x)
	default:
		return true
	}
}

func ordersText(v any) string {
	switch x := v.(type) {
	case nil:
		return "null"
	case string:
		return x
	case bool:
		return strconv.FormatBool(x)
	case float64:
		return ordersNumberText(x)
	case []any:
		s := make([]string, len(x))
		for i, item := range x {
			if item != nil {
				s[i] = ordersText(item)
			}
		}
		return strings.Join(s, ",")
	default:
		return "[object Object]"
	}
}

func ordersJSON(d *json.Decoder) (any, bool) {
	t, err := d.Token()
	if err != nil {
		return nil, false
	}
	if t == json.Delim('{') {
		var out ordersMap
		for d.More() {
			t, err := d.Token()
			if err != nil {
				return nil, false
			}
			key, ok := t.(string)
			if !ok {
				return nil, false
			}
			v, ok := ordersJSON(d)
			if !ok || !out.put(key, v) {
				return nil, false
			}
		}
		t, err = d.Token()
		return out, err == nil && t == json.Delim('}')
	}
	if t == json.Delim('[') {
		out := []any{}
		for d.More() {
			v, ok := ordersJSON(d)
			if !ok {
				return nil, false
			}
			out = append(out, v)
		}
		t, err = d.Token()
		return out, err == nil && t == json.Delim(']')
	}
	if _, delim := t.(json.Delim); delim {
		return nil, false
	}
	if n, ok := t.(json.Number); ok {
		return ordersNumber(string(n)), true
	}
	return t, true
}

func ordersDecodeJSON(s string) (any, bool) {
	if !json.Valid([]byte(s)) {
		return nil, false
	}
	d := json.NewDecoder(strings.NewReader(s))
	d.UseNumber()
	return ordersJSON(d)
}

// Plain block mappings and sequences plus JSON flow values cover the canonical card store format.
// Anything outside this grammar (anchors, tags, folded text, YAML flow syntax) goes to the shared parser.
var ordersYAMLField = regexp.MustCompile(`^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*)|$)`)

func ordersYAMLScalar(s string) (any, bool) {
	s = strings.Trim(s, " \t")
	if s == "" || s[0] == '#' {
		return nil, true
	}
	switch s[0] {
	case '{', '[', '"':
		return ordersDecodeJSON(s)
	case '\'':
		if len(s) < 2 || s[len(s)-1] != '\'' {
			return nil, false
		}
		mid := s[1 : len(s)-1]
		for i := 0; i < len(mid); i++ {
			if mid[i] == '\'' {
				i++
				if i == len(mid) || mid[i] != '\'' {
					return nil, false
				}
			}
		}
		return strings.ReplaceAll(mid, "''", "'"), true
	case '&', '*', '!', '|', '>', '%', '@', '`', ',', ']', '}':
		return nil, false
	case '?', ':', '-':
		if len(s) == 1 || s[1] == ' ' || s[1] == '\t' {
			return nil, false
		}
	}
	if i := strings.Index(s, " #"); i >= 0 {
		s = strings.TrimRight(s[:i], " \t")
	}
	if i := strings.Index(s, "\t#"); i >= 0 {
		s = strings.TrimRight(s[:i], " \t")
	}
	if strings.HasSuffix(s, ":") || strings.Contains(s, ": ") || strings.Contains(s, ":\t") || strings.ContainsRune(s, '\r') {
		return nil, false
	}
	switch s {
	case "null", "Null", "NULL", "~":
		return nil, true
	case "true", "True", "TRUE":
		return true, true
	case "false", "False", "FALSE":
		return false, true
	case ".inf", ".Inf", ".INF", "+.inf", "+.Inf", "+.INF":
		return math.Inf(1), true
	case "-.inf", "-.Inf", "-.INF":
		return math.Inf(-1), true
	case ".nan", ".NaN", ".NAN":
		return math.NaN(), true
	}
	if ordersDecimal.MatchString(s) {
		return ordersNumber(s), true
	}
	if strings.HasPrefix(s, "0x") || strings.HasPrefix(s, "0o") {
		if n := ordersRadix(s); !math.IsNaN(n) {
			return n, true
		}
	}
	return s, true
}

type ordersYAMLLine struct {
	indent int
	text   string
}

type ordersYAMLReader struct {
	lines []ordersYAMLLine
	at    int
}

func (y *ordersYAMLReader) block(indent, depth int) (any, bool) {
	if depth > 64 || y.at >= len(y.lines) || y.lines[y.at].indent != indent {
		return nil, false
	}
	line := y.lines[y.at].text
	if line == "-" || strings.HasPrefix(line, "- ") {
		var list []any
		for y.at < len(y.lines) && y.lines[y.at].indent == indent {
			line := y.lines[y.at].text
			if line != "-" && !strings.HasPrefix(line, "- ") {
				return nil, false
			}
			y.at++
			line = strings.TrimPrefix(strings.TrimPrefix(line, "-"), " ")
			var v any
			var ok bool
			if ordersYAMLField.MatchString(line) {
				v, ok = y.mapping(indent+2, depth+1, line)
			} else {
				v, ok = y.value(line, indent, depth+1)
			}
			if !ok {
				return nil, false
			}
			list = append(list, v)
		}
		return list, true
	}
	if ordersYAMLField.MatchString(line) {
		y.at++
		return y.mapping(indent, depth, line)
	}
	y.at++
	return ordersYAMLScalar(line)
}

func (y *ordersYAMLReader) mapping(indent, depth int, first string) (ordersMap, bool) {
	var m ordersMap
	for line := first; ; {
		kv := ordersYAMLField.FindStringSubmatch(line)
		if kv == nil {
			return m, false
		}
		v, ok := y.value(kv[2], indent, depth+1)
		if !ok || !m.put(kv[1], v) {
			return m, false
		}
		if y.at == len(y.lines) || y.lines[y.at].indent < indent {
			return m, true
		}
		if y.lines[y.at].indent != indent {
			return m, false
		}
		line = y.lines[y.at].text
		y.at++
	}
}

func (y *ordersYAMLReader) value(text string, indent, depth int) (any, bool) {
	text = strings.Trim(text, " \t")
	if (text == "" || strings.HasPrefix(text, "#")) && y.at < len(y.lines) && y.lines[y.at].indent > indent {
		return y.block(y.lines[y.at].indent, depth)
	}
	return ordersYAMLScalar(text)
}

func ordersNativeYAML(doc string) (any, bool) {
	doc = strings.TrimPrefix(doc, "\ufeff")
	if trimmed := strings.TrimLeft(doc, " \t\r\n"); trimmed != "" && (trimmed[0] == '{' || trimmed[0] == '[') {
		if v, ok := ordersDecodeJSON(doc); ok {
			return v, true
		}
	}
	var y ordersYAMLReader
	for line := range strings.SplitSeq(doc, "\n") {
		line = strings.TrimSuffix(line, "\r")
		line = strings.TrimRight(line, " \t")
		text := strings.TrimLeft(line, " ")
		if text == "" || text[0] == '#' {
			continue
		}
		if strings.ContainsAny(text, "\x00\x01\x02\x03\x04\x05\x06\x07\x08\x0b\x0c\x0d\x0e\x0f\x10\x11\x12\x13\x14\x15\x16\x17\x18\x19\x1a\x1b\x1c\x1d\x1e\x1f") || text[0] == '\t' || text == "..." || text == "---" {
			return nil, false
		}
		y.lines = append(y.lines, ordersYAMLLine{len(line) - len(text), text})
	}
	if len(y.lines) == 0 {
		return nil, true
	}
	v, ok := y.block(y.lines[0].indent, 0)
	return v, ok && y.at == len(y.lines)
}

const ordersAdapterScript = `
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
if (Bun.version !== '1.4.5') throw new Error('orders requires Bun 1.4.5 for the shared card adapter');
const request = JSON.parse(await Bun.stdin.text());
const { op, lib } = request;
try {
  let value;
  if (op === 'yaml') {
    value = createRequire(join(lib, 'card.ts'))('yaml').parse(request.text);
  } else if (op === 'add-items') {
    const { create, change } = await import(pathToFileURL(join(lib, 'store.ts')).href);
    const { root, area, title, body, owner, items } = request;
    const actor = { kind: 'human', name: owner };
    let card = await create(root, { area, title, body }, actor);
    for (const item of items) card = await change(root, card.id, { do: 'addItem', ...item }, actor);
    value = { id: card.id, path: card.file };
  } else {
    throw new Error('unknown shared card operation');
  }
  console.log(JSON.stringify({ value }));
} catch (error) {
  console.log(JSON.stringify({ error: error.message, yaml: op === 'yaml' && error.name === 'YAMLParseError' }));
}`

type ordersYAMLError string

func (e ordersYAMLError) Error() string { return string(e) }

func (k ordersKitchen) adapter(request map[string]any) (any, error) {
	if k.lib == "" {
		return nil, ordersFail(2, "no-cards-lib", "the card library is in neither ../dashboard/core/cards nor ../../dashboard/core/cards from "+k.here, "run the kitchen's sync, which copies the display's core/")
	}
	request["lib"] = k.lib
	input, err := json.Marshal(request)
	if err != nil {
		return nil, err
	}
	bun := os.Getenv("BUN")
	if bun == "" {
		bun = "bun"
	}
	cmd := exec.Command(bun, "--no-install", "--no-env-file", "--eval", ordersAdapterScript)
	cmd.Stdin = bytes.NewReader(input)
	output, err := cmd.Output()
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return nil, fmt.Errorf("shared card adapter: %s", strings.TrimSpace(string(exit.Stderr)))
		}
		return nil, fmt.Errorf("shared card adapter requires Bun 1.4.5: %w", err)
	}
	value, ok := ordersDecodeJSON(string(output))
	result, object := value.(ordersMap)
	if !ok || !object {
		return nil, errors.New("invalid reply from the shared card adapter")
	}
	if message, ok := result.get("error").(string); ok {
		if result.get("yaml") == true {
			return nil, ordersYAMLError(message)
		}
		return nil, errors.New(message)
	}
	return result.get("value"), nil
}

func (k ordersKitchen) yaml(text string) (any, error) {
	if v, ok := ordersNativeYAML(text); ok {
		return v, nil
	}
	if k.readYAML != nil {
		return k.readYAML(text)
	}
	return k.adapter(map[string]any{"op": "yaml", "text": text})
}
