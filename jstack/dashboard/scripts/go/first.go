package readers

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

type record map[string]any

type capture struct {
	Truth      record    `json:"truth"`
	Readers    []*string `json:"readers"`
	Marker     *string   `json:"marker"`
	Screenshot *string   `json:"screenshot,omitempty"`
}

func load(data []byte) (capture, error) {
	var input capture
	if err := json.Unmarshal(data, &input); err != nil {
		return input, err
	}
	if len(input.Readers) == 0 || slices.Contains(input.Readers, nil) {
		return input, fmt.Errorf("invalid reader capture: readers must be a non-empty list of strings")
	}
	return input, nil
}

// The closing brace of the reply's last object bounds every attempt, as in the reader scripts.
func lastObject(reply string, accept func(record) bool) record {
	end := strings.LastIndexByte(reply, '}')
	for start := end; start > 0; {
		start = strings.LastIndexByte(reply[:start], '{')
		if start < 0 {
			break
		}
		var obj record
		if json.Unmarshal([]byte(reply[start:end+1]), &obj) == nil && accept(obj) {
			return obj
		}
	}
	return nil
}

func isString(v any) bool {
	_, ok := v.(string)
	return ok
}

func nullableString(o record, key string) bool {
	v, has := o[key]
	return has && (v == nil || isString(v))
}

type mark struct {
	OK  bool   `json:"ok"`
	Why string `json:"why"`
}

type question struct {
	Q int `json:"q"`
	mark
}

type scored struct {
	Total     int        `json:"total"`
	Questions []question `json:"questions"`
}

var unreadable = mark{false, "no readable answer"}

func score(marks ...mark) scored {
	s := scored{Questions: make([]question, len(marks))}
	for i, m := range marks {
		s.Questions[i] = question{i + 1, m}
		if m.OK {
			s.Total++
		}
	}
	return s
}

func median(totals []int) int {
	slices.Sort(totals)
	return totals[(len(totals)-1)/2]
}

func firstAnswer(o record) bool {
	_, act := o["act"].(bool)
	return isString(o["page"]) && isString(o["telling"]) && act && nullableString(o, "action")
}

func marksOf(reply *string, count int) ([][3]mark, error) {
	if count == 0 {
		return nil, nil
	}
	bad := fmt.Errorf("the marker did not give %d valid marks", count)
	if reply == nil {
		return nil, bad
	}
	obj := lastObject(*reply, func(o record) bool { _, ok := o["marks"]; return ok })
	rows, _ := obj["marks"].([]any)
	if len(rows) != count {
		return nil, bad
	}
	marks := make([][3]mark, count)
	for i, row := range rows {
		o, _ := row.(map[string]any)
		for j, q := range [...]string{"q1", "q2", "q3"} {
			m, _ := o[q].(map[string]any)
			ok, valid := m["ok"].(bool)
			why, reason := m["why"].(string)
			if !valid || !reason {
				return nil, bad
			}
			marks[i][j] = mark{ok, why}
		}
	}
	return marks, nil
}

type lookRun struct {
	Answer record `json:"answer"`
	scored
}

type lookReport struct {
	Runs   []lookRun `json:"runs"`
	Median int       `json:"median"`
	Pass   bool      `json:"pass"`
}

func FirstLook(data []byte) (lookReport, error) {
	input, err := load(data)
	if err != nil {
		return lookReport{}, err
	}
	act, ok := input.Truth["act"].(bool)
	if !ok || !nullableString(input.Truth, "action") {
		return lookReport{}, fmt.Errorf("invalid first-look truth")
	}
	runs := make([]lookRun, len(input.Readers))
	count := 0
	for i, reply := range input.Readers {
		runs[i].Answer = lastObject(*reply, firstAnswer)
		if runs[i].Answer != nil {
			count++
		}
	}
	marks, err := marksOf(input.Marker, count)
	if err != nil {
		return lookReport{}, err
	}
	totals := make([]int, len(runs))
	for i := range runs {
		r := &runs[i]
		if r.Answer == nil {
			r.scored = score(unreadable, unreadable, unreadable)
			continue
		}
		m := marks[0]
		marks = marks[1:]
		saidAct := r.Answer["act"].(bool)
		switch {
		case saidAct && !act:
			m[2] = mark{false, "said act; nothing waits"}
		case !saidAct && act:
			m[2] = mark{false, "said nothing to do; " + text(input.Truth["action"])}
		case !act:
			m[2] = mark{true, "nothing to do"}
		}
		r.scored = score(m[:]...)
		totals[i] = r.Total
	}
	middle := median(totals)
	return lookReport{runs, middle, middle == 3}, nil
}
