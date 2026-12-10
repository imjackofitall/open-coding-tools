package main

import (
	"crypto/rand"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	ordersCardID     = regexp.MustCompile(`^[A-Z][A-Z0-9]*-[1-9][0-9]*$`)
	ordersCardClose  = regexp.MustCompile(`\n---(?:\n|$)`)
	ordersAreaName   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
	ordersAreaPrefix = regexp.MustCompile(`^[A-Z][A-Z0-9]*$`)
	ordersStoreFront = regexp.MustCompile(`(?s)^---\n(.*?)\n---`)
	ordersIDFile     = regexp.MustCompile(`^([A-Z][A-Z0-9]*)-([0-9]+)\.md$`)
	ordersBare       = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9 _.,/@+()'?!-]*$`)
	ordersReserved   = regexp.MustCompile(`(?i)^(null|true|false|yes|no|on|off|y|n)$`)
)

type ordersCard struct {
	id, title, area, status, owner, agent, estimate, created, updated string
	agentModel                                                        string
	openSuggestions                                                   int
	acceptance                                                        []ordersItem
	log                                                               []ordersLog
}

type ordersItem struct{ id, claimBy, verifiedResult, verifiedBy string }
type ordersLog struct{ at, by, text string }

type ordersCardFields struct {
	obj ordersMap
	at  string
	why *string
}

func (f ordersCardFields) bad(message string) {
	if *f.why == "" {
		*f.why = message
	}
}

func ordersFields(v any, at string, why *string, keys ...string) ordersCardFields {
	o, ok := v.(ordersMap)
	f := ordersCardFields{o, at, why}
	if !ok {
		f.bad(at + ": must be a map")
	} else {
		for _, key := range o.keys {
			if !slices.Contains(keys, key) {
				f.bad(f.prefix() + key + ": is not a card field")
				break
			}
		}
	}
	return f
}

func (f ordersCardFields) prefix() string {
	if f.at == "" {
		return ""
	}
	return f.at + "."
}

func (f ordersCardFields) text(key string, nullable bool) string {
	v := f.obj.get(key)
	if v == nil && nullable {
		return ""
	}
	t, ok := v.(string)
	if !ok || t == "" {
		need := f.prefix() + key + ": must be text"
		if nullable {
			need += " or null"
		}
		f.bad(need)
	} else if strings.ContainsRune(t, '\n') {
		f.bad(f.prefix() + key + ": must be one line")
	}
	return t
}

func (f ordersCardFields) one(key, fallback string, choices ...string) string {
	v := f.obj.get(key)
	if v == nil && fallback != "" {
		return fallback
	}
	t, _ := v.(string)
	if !slices.Contains(choices, t) {
		f.bad(f.prefix() + key + ": must be one of " + strings.Join(choices, ", "))
	}
	return t
}

func (f ordersCardFields) nested(key string, keys ...string) (ordersCardFields, bool) {
	v := f.obj.get(key)
	if v == nil {
		return ordersCardFields{}, false
	}
	return ordersFields(v, f.prefix()+key, f.why, keys...), true
}

func (f ordersCardFields) rows(key string) []any {
	v := f.obj.get(key)
	if v == nil {
		return nil
	}
	list, ok := v.([]any)
	if !ok {
		f.bad(key + ": must be a list")
	}
	return list
}

func (k ordersKitchen) parseCard(text, file string) (*ordersCard, string, error) {
	if !strings.HasPrefix(text, "---\n") {
		return nil, "does not start with a --- line", nil
	}
	close := ordersCardClose.FindStringIndex(text[3:])
	if close == nil {
		return nil, "has no closing --- line", nil
	}
	v, err := k.yaml(text[4 : 4+close[0]])
	if err != nil {
		var yamlErr ordersYAMLError
		if errors.As(err, &yamlErr) {
			line, _, _ := strings.Cut(yamlErr.Error(), "\n")
			return nil, "front matter is not YAML: " + line, nil
		}
		return nil, "", err
	}
	var why string
	f := ordersFields(v, "", &why, "id", "title", "area", "status", "kind", "approvedAt", "owner", "agent", "agentModel", "agentRuntime", "estimate", "size", "priority", "created", "updated", "archived", "owns", "dependsOn", "slices", "acceptance", "suggestions", "log")
	c := &ordersCard{id: f.text("id", false)}
	if !ordersCardID.MatchString(c.id) {
		f.bad("id: must look like PS-12")
	}
	c.title = f.text("title", false)
	c.area = f.text("area", false)
	if f.obj.get("status") == "shaping" {
		c.status = "idea"
	} else {
		c.status = f.one("status", "", "idea", "ready", "doing", "review", "done")
	}
	if slices.Contains(f.obj.keys, "kind") {
		f.one("kind", "", "feature", "bug", "security")
	}
	if slices.Contains(f.obj.keys, "approvedAt") {
		f.text("approvedAt", false)
	}
	c.owner = f.text("owner", false)
	c.agent = f.text("agent", true)
	if slices.Contains(f.obj.keys, "agentModel") {
		c.agentModel = f.text("agentModel", false)
	}
	if slices.Contains(f.obj.keys, "agentRuntime") {
		f.text("agentRuntime", false)
	}
	if e, ok := f.nested("estimate", "range", "confidence", "why", "by", "at"); ok {
		c.estimate = e.text("range", false)
		if e.obj.get("confidence") != nil {
			e.one("confidence", "", "1", "2", "3", "4", "5")
		}
		e.text("why", true)
		e.text("by", false)
		e.text("at", false)
	}
	if f.obj.get("priority") != nil {
		f.one("priority", "", "P0", "P1", "P2", "P3")
	}
	c.created = f.text("created", false)
	c.updated = f.text("updated", false)
	f.text("archived", true)
	// A managed card's owned paths, the cards it depends on, and its slices (specifications/jstack/plans.md).
	for _, key := range []string{"owns", "dependsOn"} {
		for n, row := range f.rows(key) {
			if t, ok := row.(string); !ok || t == "" || strings.ContainsRune(t, '\n') {
				f.bad(fmt.Sprintf("%s.%d: must be text", key, n))
			}
		}
	}
	for n, row := range f.rows("slices") {
		s := ordersFields(row, fmt.Sprintf("slices.%d", n), &why, "id", "title", "words", "state", "allocation")
		s.text("id", false)
		s.text("title", false)
		if _, ok := s.obj.get("words").(string); !ok && s.obj.get("words") != nil {
			s.bad(s.prefix() + "words: must be text")
		}
		s.one("state", "", "open", "taken")
		s.text("allocation", true)
	}
	for n, row := range f.rows("acceptance") {
		i := ordersFields(row, fmt.Sprintf("acceptance.%d", n), &why, "id", "text", "how", "command", "check", "slice", "why", "claim", "verified")
		a := ordersItem{id: i.text("id", false)}
		i.text("text", false)
		i.one("how", "", "command", "look")
		i.text("command", true)
		i.text("why", true)
		if slices.Contains(i.obj.keys, "check") {
			i.text("check", false)
		}
		if slices.Contains(i.obj.keys, "slice") {
			i.text("slice", false)
		}
		if claim, ok := i.nested("claim", "result", "evidence", "by", "at", "note"); ok {
			claim.one("result", "", "pass", "fail")
			claim.text("evidence", false)
			a.claimBy = claim.text("by", false)
			claim.text("at", false)
			claim.text("note", true)
		}
		if verdict, ok := i.nested("verified", "result", "by", "at", "note"); ok {
			a.verifiedResult = verdict.one("result", "", "pass", "fail")
			a.verifiedBy = verdict.text("by", false)
			verdict.text("at", false)
			verdict.text("note", true)
		}
		c.acceptance = append(c.acceptance, a)
	}
	for n, row := range f.rows("suggestions") {
		s := ordersFields(row, fmt.Sprintf("suggestions.%d", n), &why, "id", "by", "at", "kind", "text", "how", "command", "why", "state")
		kind := s.one("kind", "change", "change", "check", "words")
		if kind == "words" {
			if text, ok := s.obj.get("text").(string); !ok || ordersTrim(text) == "" {
				s.bad(s.prefix() + "text: must be text")
			}
		}
		s.text("id", false)
		s.text("by", false)
		s.text("at", false)
		if kind != "words" {
			s.text("text", false)
		}
		if s.obj.get("how") != nil {
			s.one("how", "", "command", "look")
		}
		s.text("command", true)
		s.text("why", true)
		if s.one("state", "open", "open", "accepted", "rejected", "replaced") == "open" {
			c.openSuggestions++
		}
	}
	for n, row := range f.rows("log") {
		l := ordersFields(row, fmt.Sprintf("log.%d", n), &why, "at", "by", "text")
		c.log = append(c.log, ordersLog{l.text("at", false), l.text("by", false), l.text("text", false)})
	}
	if why == "" && filepath.Base(file) != c.id+".md" {
		why = "id " + c.id + " does not match the file name"
	}
	if why != "" {
		return nil, why, nil
	}
	return c, "", nil
}

func (c ordersCard) moveIssue() string {
	if c.status == "ready" && len(c.acceptance) == 0 {
		return c.id + " needs at least one acceptance item before it is ready"
	}
	if c.status != "done" {
		return ""
	}
	if len(c.acceptance) == 0 {
		return c.id + " has no acceptance items to verify"
	}
	var open []string
	for _, i := range c.acceptance {
		if i.verifiedResult != "pass" {
			open = append(open, i.id)
		}
	}
	if len(open) == 0 {
		return ""
	}
	verb := "is"
	if len(open) > 1 {
		verb = "are"
	}
	return c.id + " needs every item verified pass first: " + strings.Join(open, ", ") + " " + verb + " not"
}

type ordersNewData struct {
	ID   string `json:"id"`
	Path string `json:"path"`
}

func ordersSpecParts(text string) (string, string) {
	first, rest, _ := strings.Cut(text, "\n")
	if ordersTrim(first) == "---" {
		text = rest
	}
	off := 0
	for line := range strings.SplitSeq(text, "\n") {
		if ordersTrim(line) == "---" {
			return strings.TrimSuffix(text[:off], "\n"), strings.Trim(text[min(off+len(line)+1, len(text)):], "\n")
		}
		off += len(line) + 1
	}
	return text, ""
}

func (k ordersKitchen) newCard(text string) (ordersNewData, error) {
	const retry = "fix the input and run it again"
	const input = "give title, area and owner, one per line, like title: <text>"
	var out ordersNewData
	doc, after := ordersSpecParts(text)
	v, err := k.yaml(doc)
	if err != nil {
		var yamlErr ordersYAMLError
		if errors.As(err, &yamlErr) {
			line, _, _ := strings.Cut(yamlErr.Error(), "\n")
			return out, ordersFail(2, "bad-spec", "the front matter on stdin does not parse: "+line, retry)
		}
		return out, err
	}
	spec, ok := v.(ordersMap)
	if !ok {
		return out, ordersFail(2, "bad-spec", "stdin holds no card", input)
	}
	keys := []string{"title", "area", "owner", "size", "status", "acceptance", "body"}
	var extra []string
	for _, key := range spec.keys {
		if !slices.Contains(keys, key) {
			extra = append(extra, key)
		}
	}
	if len(extra) != 0 {
		return out, ordersFail(2, "bad-spec", "unknown keys: "+strings.Join(extra, ", ")+"; a new card takes "+strings.Join(keys, ", "), retry)
	}
	var missing []string
	for _, key := range keys[:3] {
		if value, ok := spec.get(key).(string); !ok || value == "" {
			missing = append(missing, key)
		}
	}
	if len(missing) != 0 {
		return out, ordersFail(2, "bad-spec", "the card needs "+strings.Join(missing, ", "), input)
	}
	if status := spec.get("status"); status != nil && status != "idea" && status != "shaping" {
		return out, ordersFail(3, "human-only", "a new card starts as an idea, not "+ordersText(status)+"; only a human moves it on, on the board", "run it again with status: idea, or leave status out")
	}
	badItem := ordersFail(2, "bad-spec", "each acceptance item needs text, and how: command with its command, or how: look with why no command can prove it", retry)
	var items []map[string]any
	if v := spec.get("acceptance"); v != nil {
		rows, ok := v.([]any)
		if !ok {
			return out, badItem
		}
		for _, row := range rows {
			i, ok := row.(ordersMap)
			text, isText := i.get("text").(string)
			if !ok || !isText || text == "" {
				return out, badItem
			}
			how, hasHow := i.values["how"]
			command := i.get("command")
			if hasHow && (how != "command" && how != "look" || how == "command" && !ordersTruth(command)) {
				return out, badItem
			}
			if !hasHow {
				how = "look"
				if ordersTruth(command) {
					how = "command"
				}
			}
			why, _ := i.get("why").(string)
			items = append(items, map[string]any{"text": text, "how": how, "command": command, "why": why})
		}
	}
	body := after
	if v := spec.get("body"); v != nil {
		body = ""
		if ordersTruth(v) {
			body = ordersText(v) + "\n"
		}
	} else if body != "" {
		body += "\n"
	}
	title, area, owner := spec.get("title").(string), spec.get("area").(string), spec.get("owner").(string)
	if len(items) == 0 {
		out, err = k.createNative(area, title, owner, body)
	} else {
		var value any
		value, err = k.adapter(map[string]any{"op": "add-items", "root": k.root, "area": area, "title": title, "owner": owner, "body": body, "items": items})
		if err == nil {
			if result, ok := value.(ordersMap); ok {
				out.ID, _ = result.get("id").(string)
				out.Path, _ = result.get("path").(string)
			}
			if out.ID == "" || out.Path == "" {
				err = errors.New("invalid card returned by the shared card adapter")
			}
		}
	}
	if err != nil {
		return out, ordersFail(3, "refused", err.Error(), "fix the input and run "+k.command("new")+" again")
	}
	return out, nil
}

func (k ordersKitchen) createNative(area, title, owner, body string) (ordersNewData, error) {
	var out ordersNewData
	if !ordersAreaName.MatchString(area) {
		return out, fmt.Errorf("%s is not an area", area)
	}
	areaRel := ".plans/" + area
	readme, _ := os.ReadFile(filepath.Join(k.root, areaRel, "README.md"))
	var prefix string
	if front := ordersStoreFront.FindSubmatch(readme); front != nil && len(front[1]) > 0 {
		v, err := k.yaml(string(front[1]))
		if err != nil {
			return out, err
		}
		if m, ok := v.(ordersMap); ok {
			prefix, _ = m.get("prefix").(string)
		}
	}
	if !ordersAreaPrefix.MatchString(prefix) {
		return out, fmt.Errorf("%s/README.md names no prefix (like prefix: PS)", areaRel)
	}
	dir := filepath.Join(k.root, areaRel, "cards")
	if err := os.MkdirAll(dir, 0777); err != nil {
		return out, err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return out, err
	}
	var latest float64
	for _, entry := range entries {
		if m := ordersIDFile.FindStringSubmatch(entry.Name()); m != nil && m[1] == prefix {
			latest = max(latest, ordersNumber(m[2]))
		}
	}
	at := ordersStamp(time.Now())
	title = ordersTrim(title)
	if title == "" {
		return out, errors.New("The title is empty")
	}
	if strings.ContainsAny(title, "\r\n") {
		return out, errors.New("The title must be one line")
	}
	length := utf8.RuneCountInString(title)
	for _, r := range title {
		if r >= 0x10000 {
			length++
		}
	}
	if length > 120 {
		return out, errors.New("The title is longer than 120 characters")
	}
	for n := latest + 1; n > latest && !math.IsInf(n, 0); n++ {
		id := prefix + "-" + ordersNumberText(n)
		out = ordersNewData{id, areaRel + "/cards/" + id + ".md"}
		file := filepath.Join(dir, id+".md")
		if err := ordersLinkNew(file, ordersCardBytes(id, title, area, owner, at, body)); err != nil {
			if os.IsExist(err) {
				if n+1 == n {
					break
				}
				continue
			}
			return out, err
		}
		if err := k.commitNewCard(out); err != nil {
			if removeErr := os.Remove(file); removeErr != nil && !os.IsNotExist(removeErr) {
				return out, errors.Join(err, removeErr)
			}
			return out, err
		}
		return out, nil
	}
	return out, fmt.Errorf("%s has no representable next card ID", areaRel)
}

func ordersLinkNew(file, text string) error {
	// A hard link publishes complete bytes without overwriting another maker's card.
	tmp := filepath.Join(filepath.Dir(file), "."+filepath.Base(file)+"."+rand.Text()+".tmp")
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0666)
	if err != nil {
		return err
	}
	defer os.Remove(tmp)
	_, err = f.WriteString(text)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Link(tmp, file)
}

func ordersCardBytes(id, title, area, owner, at, body string) string {
	return "---\nid: " + ordersScalar(id) + "\ntitle: " + ordersScalar(title) + "\narea: " + ordersScalar(area) + "\nstatus: idea\nowner: " + ordersScalar(owner) +
		"\nagent: null\nestimate: null\npriority: null\ncreated: " + ordersScalar(at) + "\nupdated: " + ordersScalar(at) +
		"\narchived: null\nacceptance: []\nsuggestions: []\nlog:\n  - at: " + ordersScalar(at) + "\n    by: " + ordersScalar(owner) + "\n    text: created\n---\n\n" + body
}

func ordersScalar(v string) string {
	if ordersBare.MatchString(v) && !strings.HasSuffix(v, " ") && !ordersReserved.MatchString(v) {
		return v
	}
	var out strings.Builder
	out.WriteByte('"')
	for _, r := range v {
		switch r {
		case '\\', '"':
			out.WriteByte('\\')
			out.WriteRune(r)
		case '\b':
			out.WriteString(`\b`)
		case '\t':
			out.WriteString(`\t`)
		case '\n':
			out.WriteString(`\n`)
		case '\f':
			out.WriteString(`\f`)
		case '\r':
			out.WriteString(`\r`)
		default:
			if r < 0x20 {
				fmt.Fprintf(&out, `\u%04x`, r)
			} else {
				out.WriteRune(r)
			}
		}
	}
	out.WriteByte('"')
	return out.String()
}
