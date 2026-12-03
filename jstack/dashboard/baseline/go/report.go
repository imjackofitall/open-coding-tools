package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

type record map[string]json.RawMessage

type field struct {
	key   string
	value any
}

type object []field

func (o object) MarshalJSON() ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	buf.WriteByte('{')
	for i, f := range o {
		if i > 0 {
			buf.WriteByte(',')
		}
		if err := enc.Encode(f.key); err != nil {
			return nil, err
		}
		buf.Truncate(buf.Len() - 1)
		buf.WriteByte(':')
		if err := enc.Encode(f.value); err != nil {
			return nil, err
		}
		buf.Truncate(buf.Len() - 1)
	}
	buf.WriteByte('}')
	return buf.Bytes(), nil
}

func read[T any](raw json.RawMessage) (T, bool) {
	var value T
	if len(raw) == 0 || string(raw) == "null" {
		return value, false
	}
	err := json.Unmarshal(raw, &value)
	return value, err == nil
}

// The raw object is already valid JSON. Keep its key order for the report's tables.
func fields(raw json.RawMessage) (object, bool) {
	if len(raw) == 0 || raw[0] != '{' {
		return nil, false
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	if _, err := d.Token(); err != nil {
		return nil, false
	}
	var result object
	for d.More() {
		key, err := d.Token()
		if err != nil {
			return nil, false
		}
		var value json.RawMessage
		if err := d.Decode(&value); err != nil {
			return nil, false
		}
		result = append(result, field{key.(string), value})
	}
	return result, true
}

func duration(raw json.RawMessage) (float64, bool) {
	n, ok := read[float64](raw)
	return n, ok && n >= 0
}

func count(raw json.RawMessage) (float64, bool) {
	n, ok := duration(raw)
	return n, ok && n <= 1<<53-1 && n == math.Trunc(n)
}

func round(n float64) float64 { return math.Floor(n*10+0.5) / 10 }
func median[T int | float64](ns []T) T {
	slices.Sort(ns)
	return ns[(len(ns)-1)/2]
}

var (
	htmlStart = regexp.MustCompile(`(?i)<html(?:[[:space:]\v\x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]|>)`)
	psTime    = regexp.MustCompile(`^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$`)
)

func cpuSeconds(raw json.RawMessage) (float64, error) {
	text, _ := read[string](raw)
	m := psTime.FindStringSubmatch(strings.TrimSpace(text))
	if m == nil {
		return 0, errors.New("missing or invalid service CPU time")
	}
	var seconds float64
	for i, scale := range [...]float64{86400, 3600, 60, 1} {
		if m[i+1] == "" {
			continue
		}
		n, err := strconv.ParseFloat(m[i+1], 64)
		if err != nil {
			return 0, errors.New("missing or invalid service CPU time")
		}
		seconds += n * scale
	}
	return seconds, nil
}

// Count the gzip stream without retaining it; its size depends on the runtime compressor.
type byteCount int

func (n *byteCount) Write(p []byte) (int, error) {
	*n += byteCount(len(p))
	return len(p), nil
}

func gzipCounter() func(string) int {
	var size byteCount
	w := gzip.NewWriter(&size)
	return func(text string) int {
		size = 0
		w.Reset(&size)
		// Closing flushes to byteCount, which cannot fail.
		_, _ = io.WriteString(w, text)
		_ = w.Close()
		return int(size)
	}
}

func jsStringSize(s string) int {
	n := len(s) + 2
	for _, r := range s {
		switch r {
		case '\\', '"', '\b', '\f', '\n', '\r', '\t':
			n++
		default:
			if r < ' ' {
				n += 5
			}
		}
	}
	return n
}

func jsonSize(value any) int {
	switch v := value.(type) {
	case string:
		return jsStringSize(v)
	case []any:
		n := 2 + max(0, len(v)-1)
		for _, item := range v {
			n += jsonSize(item)
		}
		return n
	case map[string]any:
		n := 2 + max(0, len(v)-1)
		for k, item := range v {
			n += jsStringSize(k) + 1 + jsonSize(item)
		}
		return n
	case json.Number:
		x, _ := v.Float64()
		if math.IsInf(x, 0) {
			return 4 // JSON.stringify emits null for a number outside the finite range.
		}
		b, _ := json.Marshal(x + 0) // JSON.stringify emits 0 for negative zero.
		return len(b)
	case bool:
		if v {
			return 4
		}
		return 5
	default:
		return 4 // null
	}
}

func buildReport(input record) (object, bool, error) {
	date, _ := read[string](input["date"])
	_, dateErr := time.Parse(time.RFC3339Nano, date)
	if dateErr != nil {
		_, dateErr = time.Parse(time.DateOnly, date)
	}
	git, _ := read[record](input["gitStatus"])
	before, beforeOK := read[string](git["before"])
	after, afterOK := read[string](git["after"])
	if dateErr != nil || !beforeOK || !afterOK || len(input["source"]) == 0 || input["source"][0] != '{' || len(input["machine"]) == 0 || input["machine"][0] != '{' {
		return nil, false, errors.New("missing capture provenance")
	}
	startup, _ := read[record](input["startup"])
	listening, ok := duration(startup["listeningMs"])
	_, ready := duration(startup["nextReadyMs"])
	if !ok || (!ready && string(startup["nextReadyMs"]) != "null") {
		return nil, false, errors.New("missing or invalid startup observation")
	}
	page, _ := read[record](input["page"])
	html, _ := read[string](page["html"])
	firstPage, firstOK := duration(page["firstPageMs"])
	pageSamples, _ := read[[]json.RawMessage](page["pageMs"])
	if !firstOK || !htmlStart.MatchString(html) || len(pageSamples) == 0 {
		return nil, false, errors.New("missing or invalid page observation")
	}
	pages := make([]float64, len(pageSamples))
	pageRuns := make([]float64, len(pageSamples))
	for i, raw := range pageSamples {
		t, ok := duration(raw)
		if !ok {
			return nil, false, errors.New("missing or invalid page observation")
		}
		pages[i], pageRuns[i] = t, round(t)
	}
	stream, _ := read[record](input["stream"])
	warmS, warmOK := duration(input["warmS"])
	warm, _ := read[[]json.RawMessage](stream["warm"])
	frames, framesOK := count(stream["frames"])
	if !warmOK || len(warm) != len(pages) || !framesOK {
		return nil, false, errors.New("missing or invalid stream observations")
	}
	cpuS, cpuOK := duration(input["cpuS"])
	service, _ := read[record](input["service"])
	wall, wallOK := duration(service["wall"])
	ticks, ticksOK := count(service["ticks"])
	if !cpuOK || cpuS == 0 || !wallOK || wall == 0 || !ticksOK {
		return nil, false, errors.New("missing or invalid service observation")
	}
	tabs, ok := fields(input["tabs"])
	if !ok {
		return nil, false, errors.New("missing or invalid tab sections")
	}
	for i := range tabs {
		keys, ok := read[[]*string](tabs[i].value.(json.RawMessage))
		if !ok || slices.Contains(keys, nil) {
			return nil, false, errors.New("missing or invalid tab sections")
		}
		tabs[i].value = keys
	}
	var times [4]float64
	for i, key := range [...]string{"idleStart", "idleEnd", "cpuStart", "cpuEnd"} {
		n, err := cpuSeconds(service[key])
		if err != nil {
			return nil, false, err
		}
		times[i] = n
	}
	idle, used := (times[1]-times[0])/cpuS, times[3]-times[2]
	if idle < 0 || used < 0 {
		return nil, false, errors.New("service CPU time went backwards")
	}
	var msPerTick any
	if ticks != 0 {
		msPerTick = round((used - idle*wall) * 1000 / ticks)
	}
	gzipSize := gzipCounter()
	streamResult, err := sampleStream(stream["cold"], warm, frames, tabs, gzipSize)
	if err != nil {
		return nil, false, err
	}
	unchanged := before == after
	status, _ := fields(input["gitStatus"])
	status = slices.DeleteFunc(status, func(f field) bool { return f.key == "unchanged" })
	status = append(status, field{"unchanged", unchanged})
	return object{
		{"date", date}, {"source", input["source"]}, {"machine", input["machine"]},
		{"method", object{
			{"serverStart", "spawn `bun --bun run dev` to the port accepting a TCP connection; nextReadyMs is Next's own \"Ready in\" line"},
			{"page", fmt.Sprintf("GET / once (dev compiles it), then %d warm reads; bytes are the HTML as sent, before compression", len(pages))},
			{"stream", fmt.Sprintf("cold: the first frame of the first connection. warm: after %s s with one viewer, %d fresh connections; the time is request to the first frame", numberText(warmS), len(warm))},
			{"perTab", "firstFrameBytes is the full captured event; ownSectionsBytes is what the named sections would cost on their own"},
			{"samplerCpu", fmt.Sprintf("the server process's CPU (ps time) over %[1]s s with one viewer, less its idle CPU over %[1]s s with none, divided by stream events seen", numberText(cpuS))},
		}},
		{"error", nil},
		{"serverStart", object{{"listeningMs", round(listening)}, {"nextReadyMs", startup["nextReadyMs"]}, {"mode", "next dev"}}},
		{"page", object{{"firstRequestMs", round(firstPage)}, {"medianMs", round(median(pages))}, {"runsMs", pageRuns}, {"bytes", len(html)}, {"gzipBytes", gzipSize(html)}}},
		{"stream", streamResult},
		{"samplerCpu", object{{"msPerTick", msPerTick}, {"ticks", ticks}, {"windowS", round(wall)}, {"cpuWithViewerS", round(used*100) / 100}, {"idleCpuPerS", round(idle*1000) / 1000}}},
		{"gitStatus", status},
	}, unchanged, nil
}

func numberText(n float64) string {
	b, _ := json.Marshal(n + 0)
	return string(b)
}
