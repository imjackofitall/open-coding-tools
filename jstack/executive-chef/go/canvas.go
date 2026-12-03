package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

func canvasShim() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "Library/Application Support/node-terminal/canvas-control/nodeterm.sh")
}

func canvasAvailable() bool { return exists(canvasShim()) }

func canvas(root string, args ...string) result {
	if !canvasAvailable() {
		return result{code: 1, stderr: fmt.Sprintf("no nodeterm CLI at %s: run this in a nodeterm agent node", canvasShim())}
	}
	return run(root, "sh", append([]string{canvasShim()}, args...)...)
}

type canvasError struct{ code, message string }

func (e *canvasError) Error() string { return e.message }

func canvasErrorIs(err error, code string) bool {
	var e *canvasError
	return errors.As(err, &e) && e.code == code
}

func canvasCall(root string, args ...string) (string, error) {
	if !canvasAvailable() {
		return "", &canvasError{"no-canvas", fmt.Sprintf("no nodeterm CLI at %s: run this in a nodeterm agent node", canvasShim())}
	}
	r := canvas(root, args...)
	if r.code != 0 {
		why := r.stderr
		if why == "" {
			why = r.stdout
		}
		return "", &canvasError{"canvas-call", fmt.Sprintf("nodeterm %s failed: %s", strings.Join(args, " "), strings.TrimSpace(why))}
	}
	return r.stdout, nil
}

type canvasNode struct {
	ID, Kind, Title, Parent string
}

var canvasLine = regexp.MustCompile(`^(\S+) \[([^\]]+)\] (.*) @ (-?\d+),(-?\d+) (\d+)×(\d+)(?: in (\S+))?(?: — .*)?$`)

func canvasNodes(root string) ([]canvasNode, error) {
	text, err := canvasCall(root, "list", "--geometry=on")
	if err != nil {
		return nil, err
	}
	var nodes []canvasNode
	for _, line := range strings.Split(text, "\n") {
		if m := canvasLine.FindStringSubmatch(line); m != nil {
			nodes = append(nodes, canvasNode{m[1], m[2], m[3], m[8]})
		}
	}
	return nodes, nil
}

type canvasRecord struct {
	Slice   string   `json:"slice"`
	Node    string   `json:"node"`
	Title   string   `json:"title"`
	Frame   *string  `json:"frame"`
	Earlier []string `json:"earlier,omitempty"`
}

func (r canvasRecord) ids() []string {
	ids := []string{r.Node}
	if r.Frame != nil {
		ids = append(ids, *r.Frame)
	}
	return append(ids, r.Earlier...)
}

func readCanvasRecord(file string) (canvasRecord, error) {
	var record canvasRecord
	body, err := os.ReadFile(file)
	if os.IsNotExist(err) {
		return record, nil
	}
	if err != nil {
		return record, err
	}
	var raw struct{ Node, Frame, Earlier any }
	if err := json.Unmarshal(body, &raw); err != nil {
		return record, err
	}
	record.Node, _ = raw.Node.(string)
	if frame, ok := raw.Frame.(string); ok {
		record.Frame = &frame
	}
	if earlier, ok := raw.Earlier.([]any); ok {
		for _, v := range earlier {
			if id, ok := v.(string); ok {
				record.Earlier = append(record.Earlier, id)
			}
		}
	}
	return record, nil
}

func canvasOwned(root string, nodes []canvasNode) (map[string]bool, error) {
	dir := filepath.Join(root, nodesDir)
	files, err := os.ReadDir(dir)
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	mine := make(map[string]bool)
	for _, f := range files {
		if !strings.HasSuffix(f.Name(), ".json") {
			continue
		}
		r, err := readCanvasRecord(filepath.Join(dir, f.Name()))
		if err != nil {
			return nil, err
		}
		for _, id := range r.ids() {
			if id != "" {
				mine[id] = true
			}
		}
	}
	inferred := make(map[string]bool)
	for _, n := range nodes {
		if n.Parent == "" {
			continue
		}
		if kept, seen := inferred[n.Parent]; !seen || kept {
			inferred[n.Parent] = mine[n.ID]
		}
	}
	for _, n := range nodes {
		if n.Kind == "group" && n.Parent == "" && inferred[n.ID] {
			mine[n.ID] = true
		}
	}
	return mine, nil
}

func canvasCloseFor(root, slice string) ([]string, error) {
	r, err := readCanvasRecord(filepath.Join(root, nodesDir, slice+".json"))
	if err != nil {
		return nil, err
	}
	nodes, err := canvasNodes(root)
	if err != nil {
		return nil, err
	}
	mine, err := canvasOwned(root, nodes)
	if err != nil {
		return nil, err
	}
	word := regexp.MustCompile(`(^|[^\w.-])` + regexp.QuoteMeta(slice) + `($|[^\w.-])`)
	var closing, frames []string
	gone, seen := make(map[string]bool), make(map[string]bool)
	for _, n := range nodes {
		if n.Kind != "group" && (n.ID == r.Node || word.MatchString(n.Title)) {
			closing = append(closing, n.ID)
			gone[n.ID] = true
			if mine[n.Parent] && !seen[n.Parent] {
				frames = append(frames, n.Parent)
				seen[n.Parent] = true
			}
		}
	}
	for _, n := range nodes {
		if n.Parent != "" && !gone[n.ID] {
			seen[n.Parent] = false
		}
	}
	for _, frame := range frames {
		if seen[frame] && !gone[frame] {
			closing = append(closing, frame)
		}
	}
	return closing, nil
}

func canvasTidy(root string) result {
	if !canvasAvailable() {
		return result{code: 43, stderr: fmt.Sprintf("no nodeterm CLI at %s: run this in a nodeterm agent node", canvasShim())}
	}
	return run(root, bunExecutable(), frameworkFile(root, "canvas-bridge.ts"), root, canvasShim())
}

func canvasTidyError(r result) error {
	message := strings.TrimSpace(r.output())
	switch r.code {
	case 0:
		return nil
	case 41:
		return &canvasError{"canvas-call", message}
	case 42:
		return &canvasError{"moved-other", message}
	case 43:
		return &canvasError{"no-canvas", message}
	default:
		return errors.New(message)
	}
}
