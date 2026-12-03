package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

func frame(raw json.RawMessage) (float64, string, json.RawMessage, error) {
	f, _ := read[record](raw)
	ms, msOK := duration(f["ms"])
	text, textOK := read[string](f["text"])
	if !msOK || !textOK {
		return 0, "", nil, errors.New("missing or invalid stream frame")
	}
	body, end := strings.CutSuffix(text, "\n\n")
	if !end || strings.HasPrefix(text, ":") {
		return 0, "", nil, errors.New("missing stream frame data")
	}
	var data string
	found := false
	for line := range strings.SplitSeq(body, "\n") {
		if strings.HasPrefix(line, "event:") && line != "event: message" {
			return 0, "", nil, errors.New("missing stream frame data")
		}
		if value, ok := strings.CutPrefix(line, "data: "); ok && !found {
			data, found = value, true
		}
	}
	if !found {
		return 0, "", nil, errors.New("missing stream frame data")
	}
	payload := json.RawMessage(strings.Trim(data, " \t\r\n"))
	var value record
	if err := json.Unmarshal(payload, &value); err != nil {
		var syntax *json.SyntaxError
		if errors.As(err, &syntax) {
			return 0, "", nil, errors.New("invalid stream frame JSON")
		}
	}
	if value == nil {
		return 0, "", nil, errors.New("invalid stream frame data")
	}
	if value["badges"] != nil || value["sections"] != nil {
		if len(value["badges"]) == 0 || value["badges"][0] != '{' || len(value["sections"]) == 0 || value["sections"][0] != '{' {
			return 0, "", nil, errors.New("invalid stream frame data")
		}
		payload = value["sections"]
	}
	return ms, text, payload, nil
}

func sampleStream(cold json.RawMessage, warm []json.RawMessage, frames float64, tabs object, gzipSize func(string) int) (object, error) {
	coldMS, coldText, _, err := frame(cold)
	if err != nil {
		return nil, err
	}
	warmMS := make([]float64, len(warm))
	warmRuns := make([]float64, len(warm))
	warmBytes := make([]int, len(warm))
	var last string
	var payload json.RawMessage
	for i, saved := range warm {
		ms, text, sections, err := frame(saved)
		if err != nil {
			return nil, err
		}
		warmMS[i], warmRuns[i], warmBytes[i] = ms, round(ms), len(text)
		last, payload = text, sections
	}
	sections, _ := fields(payload)
	sizes := make(map[string]int, len(sections))
	for i := range sections {
		f := &sections[i]
		d := json.NewDecoder(bytes.NewReader(f.value.(json.RawMessage)))
		d.UseNumber()
		var v any
		if err := d.Decode(&v); err != nil {
			return nil, err
		}
		n := jsStringSize(f.key) + 1 + jsonSize(v)
		f.value, sizes[f.key] = n, n
	}
	slices.SortStableFunc(sections, func(a, b field) int { return b.value.(int) - a.value.(int) })
	for i := range tabs {
		keys := tabs[i].value.([]*string)
		var n int
		for _, key := range keys {
			if *key == "*" {
				n = len(last)
				break
			}
			n += sizes[*key]
		}
		tabs[i].value = object{{"firstFrameBytes", len(last)}, {"ownSectionsBytes", n}, {"sections", keys}}
	}
	return object{
		{"cold", object{{"ms", round(coldMS)}, {"bytes", len(coldText)}}},
		{"warm", object{{"medianMs", round(median(warmMS))}, {"runsMs", warmRuns}, {"medianBytes", median(warmBytes)}, {"gzipBytes", gzipSize(last)}}},
		{"framesDuringWarmUp", frames}, {"sectionBytes", sections}, {"perTab", tabs},
	}, nil
}
