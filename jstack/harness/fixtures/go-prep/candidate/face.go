package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
)

type presenter struct {
	emit   func(fields)
	answer func(any) error
	close  func() error
}

func terminalFace(oct string, flags fields) presenter {
	in, send, err := os.Pipe()
	check(err)
	recv, out, err := os.Pipe()
	check(err)
	cmd := exec.Command("node", filepath.Join(oct, "prep/go/face.mjs"), jsonWord(flags))
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.ExtraFiles = []*os.File{in, out}
	err = cmd.Start()
	in.Close()
	out.Close()
	if err != nil {
		send.Close()
		recv.Close()
		check(err)
	}
	e, d := json.NewEncoder(send), json.NewDecoder(recv)
	return presenter{func(ev fields) { check(e.Encode(ev)) }, d.Decode, func() error { send.Close(); defer recv.Close(); return cmd.Wait() }}
}

func plainFace(dry bool) presenter {
	fmt.Print("prep in plain mode: no screen, no motion.")
	if dry {
		fmt.Print(" Dry run: nothing is written.")
	}
	fmt.Println()
	total, route := 10, ""
	return presenter{emit: func(e fields) {
		n := as[int](e["n"])
		switch e["type"] {
		case "begin":
			total, route = len(as[[]fields](e["steps"])), as[string](e["route"])
		case "sheet":
			steps := as[[]fields](e["steps"])
			total = len(steps)
			version := ""
			if e["version"] != nil {
				version = ", jstack " + text(e["version"], "")
			}
			fmt.Printf("The run sheet for %s%s:\n", e["repo"], version)
			for _, s := range steps {
				state := as[string](s["state"])
				label := map[string]string{"todo": "to do", "skip": "skipped"}[state]
				if label == "" {
					label = state
				}
				if s["why"] != nil {
					label += ", " + text(s["why"], "")
				}
				if state != "done" && state != "skip" {
					if cmds := as[[]string](s["cmds"]); len(cmds) != 0 {
						label += ". Runs " + strings.Join(cmds, ", then ")
					}
					if w := as[string](s["writes"]); w != "" && w != "nothing" {
						label += ". Writes " + w
					}
					if s["network"] == true {
						label += ". Uses the network"
					}
				}
				fmt.Printf("  Step %d, %s: %s.\n", s["n"], s["name"], label)
			}
		case "step":
			dry := ""
			if e["dry"] == true {
				dry = ", dry run"
			}
			fmt.Printf("Step %d of %d, %s%s.\n", n, total, e["name"], dry)
		case "command":
			fmt.Println("Running", e["cmd"])
		case "line":
			fmt.Println(e["text"])
		case "done":
			tenths := (as[int64](e["ms"]) + 50) / 100
			duration := fmt.Sprintf("%g s", float64(tenths)/10)
			if tenths >= 600 {
				duration = fmt.Sprintf("%d min %d s", tenths/600, (tenths%600+5)/10)
			}
			fmt.Println(strings.TrimRight(fmt.Sprintf("Step %d: done in %s. %s", n, duration, text(e["summary"], "")), " "))
		case "skipped":
			fmt.Printf("Step %d: skipped, %s.\n", n, e["why"])
		case "failed":
			exit := ""
			if e["exit"] != nil {
				exit = fmt.Sprintf(", exit %v", e["exit"])
			}
			fmt.Printf("Step %d: failed%s. %s\n", n, exit, e["message"])
			if e["fix"] != nil {
				fmt.Println("Fix:", e["fix"])
			}
			if e["log"] != nil {
				fmt.Println("Full log:", e["log"])
			}
			if route != "undo" {
				fmt.Println("Run prep again to retry.")
			}
		case "stopped":
			fmt.Printf("Step %d: stopped by you at %s. Run prep again to pick up from here.\n", n, e["time"])
		case "note":
			if e["level"] == "warn" {
				fmt.Print("Warning: ")
			}
			fmt.Println(e["text"])
		case "answer":
			if e["auto"] == true {
				v := text(e["value"], "null")
				if yes, ok := e["value"].(bool); ok {
					v = "no"
					if yes {
						v = "yes"
					}
				}
				fmt.Printf("%s: %s (the default, --yes)\n", e["id"], v)
			}
		case "end":
			if e["exit"] == 0 {
				fmt.Println("Done.", e["summary"])
			} else {
				fmt.Printf("Stopped, exit %d. %s\n", e["exit"], e["summary"])
			}
			if e["run"] != nil {
				fmt.Printf("This run's record: %s. prep undo puts it back.\n", e["run"])
			}
		}
	}, close: func() error { return nil }}
}

func jsonFace() presenter {
	steps := map[int]fields{}
	errors, sources := []fields{}, []fields{}
	data := fields{"route": nil, "repo": nil, "version": nil, "dryRun": false, "run": nil, "steps": nil}
	exit := 2
	return presenter{emit: func(e fields) {
		n := as[int](e["n"])
		s := steps[n]
		switch e["type"] {
		case "begin":
			data["route"], data["dryRun"] = e["route"], e["dryRun"]
		case "sheet":
			data["repo"], data["version"], data["route"] = e["repo"], e["version"], e["route"]
		case "step":
			steps[n] = fields{"n": n, "name": e["name"], "state": "running", "ms": 0, "summary": nil, "commands": []fields{}}
		case "result":
			s["commands"] = append(as[[]fields](s["commands"]), fields{"cmd": e["cmd"], "exit": e["exit"], "ms": e["ms"]})
			sources = append(sources, fields{"source": e["cmd"], "readAt": iso()})
		case "done":
			s["state"], s["ms"], s["summary"] = "done", e["ms"], e["summary"]
		case "skipped":
			s["state"], s["summary"] = "skipped", e["why"]
		case "stopped":
			s["state"] = "stopped"
			errors = append(errors, fields{"code": "stopped", "message": fmt.Sprintf("step %d stopped by you at %s", n, e["time"]), "fix": "prep --plain --yes --json"})
		case "failed":
			s["state"], s["summary"] = "failed", e["message"]
			errors = append(errors, fields{"code": text(e["code"], fmt.Sprintf("step-%d-failed", n)), "message": e["message"], "fix": text(e["fix"], "cat "+text(e["log"], "the step's log"))})
		case "end":
			exit, data["run"] = as[int](e["exit"]), e["run"]
		}
	}, close: func() error {
		ordered := make([]fields, 0, len(steps))
		for _, s := range steps {
			ordered = append(ordered, s)
		}
		sort.Slice(ordered, func(i, j int) bool { return as[int](ordered[i]["n"]) < as[int](ordered[j]["n"]) })
		data["steps"] = ordered
		_, err := fmt.Print(pretty(fields{"verb": "prep", "exit": exit, "ok": exit == 0, "data": data, "errors": errors, "sources": sources}))
		return err
	}}
}
