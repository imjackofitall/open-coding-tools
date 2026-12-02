package readers

import (
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
)

type coldAnswer struct {
	needs   map[string]any
	cooks   []any
	landed  []any
	changed map[string]any
}

func quantity(o map[string]any, key string) bool {
	x, has := o[key]
	n, ok := x.(float64)
	return has && (x == nil || (ok && n >= 0 && n <= 1<<53-1 && n == math.Trunc(n)))
}

func rows(o record, key string, valid func(map[string]any) bool) ([]any, bool) {
	x, has := o[key]
	if x == nil && has {
		return nil, true
	}
	list, ok := x.([]any)
	if !ok {
		return nil, false
	}
	for _, row := range list {
		m, ok := row.(map[string]any)
		if !ok || !isString(m["slice"]) || !valid(m) {
			return nil, false
		}
	}
	return list, true
}

func coldAnswerOf(o record) (coldAnswer, bool) {
	needs, _ := o["needs"].(map[string]any)
	items, ok := needs["items"].([]any)
	if !ok || !quantity(needs, "count") || slices.ContainsFunc(items, func(item any) bool { return !isString(item) }) {
		return coldAnswer{}, false
	}
	changed, _ := o["changed"].(map[string]any)
	h, has := changed["hypotheses"]
	if !quantity(changed, "decisions") || !quantity(changed, "faultsChanged") || !has || (h != nil && h != "measured" && h != "not measured") {
		return coldAnswer{}, false
	}
	cooks, cooksOK := rows(o, "cooks", func(c map[string]any) bool {
		switch c["state"] {
		case "working", "idle", "stuck", "done", "ended", "failed":
			return true
		}
		return false
	})
	landed, landedOK := rows(o, "landed", func(p map[string]any) bool {
		switch p["verdict"] {
		case "PASS", "ISSUES", "BLOCKED":
			return nullableString(p, "commit")
		}
		return false
	})
	return coldAnswer{needs, cooks, landed, changed}, cooksOK && landedOK
}

func upper(s string) string { return strings.ToUpper(strings.TrimSpace(s)) }

func text(v any) string {
	switch x := v.(type) {
	case nil:
		return "null"
	case float64:
		return strconv.FormatFloat(x+0, 'f', -1, 64)
	default:
		return x.(string)
	}
}

func sameCommit(a, b any) bool {
	if a == nil || b == nil {
		return a == b
	}
	x, y := a.(string), b.(string)
	switch {
	case strings.HasPrefix(x, y):
		x = y
	case !strings.HasPrefix(y, x):
		return false
	}
	n := 0
	for _, r := range x {
		n += utf16.RuneLen(r)
		if n >= 7 {
			return true
		}
	}
	return false
}

func needsMark(a, t map[string]any) mark {
	if a["count"] != t["count"] {
		return mark{false, fmt.Sprintf("count %s for %s", text(a["count"]), text(t["count"]))}
	}
	var said strings.Builder
	for i, item := range a["items"].([]any) {
		if i != 0 {
			said.WriteString(" | ")
		}
		said.WriteString(item.(string))
	}
	names := upper(said.String())
	var lost []string
	for _, item := range t["items"].([]any) {
		if name := item.(string); !strings.Contains(names, upper(name)) {
			lost = append(lost, name)
		}
	}
	if len(lost) != 0 {
		return mark{false, "missed " + strings.Join(lost, ", ")}
	}
	return mark{true, "count " + text(t["count"])}
}

func cooksMark(a, t []any) mark {
	if a == nil || t == nil {
		switch {
		case a == nil && t == nil:
			return mark{true, "no cooks"}
		case a == nil:
			return mark{false, "no cooks read"}
		default:
			return mark{false, "cooks where there are none"}
		}
	}
	got := make(map[string]string, len(a))
	var order []string
	for _, c := range a {
		row := c.(map[string]any)
		k := upper(row["slice"].(string))
		if _, has := got[k]; !has {
			order = append(order, k)
		}
		got[k] = row["state"].(string)
	}
	known := make(map[string]bool, len(t))
	var off []string
	for _, c := range t {
		row := c.(map[string]any)
		slice, state := row["slice"].(string), row["state"].(string)
		k := upper(slice)
		known[k] = true
		if said := got[k]; said != state {
			if said == "" {
				said = "missing"
			}
			off = append(off, fmt.Sprintf("%s %s for %s", slice, said, state))
		}
	}
	for _, k := range order {
		if !known[k] {
			off = append(off, k+" is no cook")
		}
	}
	if len(off) > 0 {
		return mark{false, strings.Join(off, "; ")}
	}
	return mark{true, fmt.Sprintf("%d cooks", len(t))}
}

func platesMark(a, t []any) mark {
	if a == nil || t == nil {
		switch {
		case a == nil && t == nil:
			return mark{true, "no plates"}
		case a == nil:
			return mark{false, "no plates read"}
		default:
			return mark{false, "plates where there are none"}
		}
	}
	known := make(map[string]bool, len(t))
	var off []string
	for _, p := range t {
		row := p.(map[string]any)
		slice := row["slice"].(string)
		k := upper(slice)
		known[k] = true
		if !slices.ContainsFunc(a, func(g any) bool {
			got := g.(map[string]any)
			return k == upper(got["slice"].(string)) && row["verdict"] == got["verdict"] && sameCommit(got["commit"], row["commit"])
		}) {
			off = append(off, slice+" wrong or missing")
		}
	}
	for _, g := range a {
		slice := g.(map[string]any)["slice"].(string)
		if !known[upper(slice)] {
			off = append(off, slice+" is no plate")
		}
	}
	if len(off) > 0 {
		return mark{false, strings.Join(off, "; ")}
	}
	return mark{true, fmt.Sprintf("%d plates", len(t))}
}

func changesMark(a, t map[string]any) mark {
	var off []string
	for _, field := range [...]struct{ key, label string }{{"decisions", "decisions"}, {"faultsChanged", "fault changes"}, {"hypotheses", "hypotheses"}} {
		if a[field.key] != t[field.key] {
			off = append(off, fmt.Sprintf("%s %s for %s", field.label, text(a[field.key]), text(t[field.key])))
		}
	}
	if len(off) > 0 {
		return mark{false, strings.Join(off, "; ")}
	}
	return mark{true, fmt.Sprintf("%s decisions, %s fault changes", text(t["decisions"]), text(t["faultsChanged"]))}
}

type coldReport struct {
	Screenshot *string  `json:"screenshot,omitempty"`
	Runs       []scored `json:"runs"`
	Median     int      `json:"median"`
}

func ColdRead(data []byte) (coldReport, error) {
	input, err := load(data)
	if err != nil {
		return coldReport{}, err
	}
	truth, ok := coldAnswerOf(input.Truth)
	if !ok {
		return coldReport{}, fmt.Errorf("invalid cold-read truth")
	}
	runs := make([]scored, len(input.Readers))
	totals := make([]int, len(runs))
	for i, reply := range input.Readers {
		var answer coldAnswer
		if lastObject(*reply, func(o record) bool {
			var valid bool
			answer, valid = coldAnswerOf(o)
			return valid
		}) == nil {
			runs[i] = score(unreadable, unreadable, unreadable, unreadable)
			continue
		}
		runs[i] = score(needsMark(answer.needs, truth.needs), cooksMark(answer.cooks, truth.cooks), platesMark(answer.landed, truth.landed), changesMark(answer.changed, truth.changed))
		totals[i] = runs[i].Total
	}
	return coldReport{input.Screenshot, runs, median(totals)}, nil
}
