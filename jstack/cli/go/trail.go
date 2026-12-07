package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

var trailFields = [...]string{"ts", "phase", "decision", "why", "evidence", "result", "slice", "operation"}

// Each of slice and operation came last in its turn: files started under the older headers still read and take
// new rows, whose cells are read by position.
const trailOldHeader = "ts\tphase\tdecision\twhy\tevidence\tresult"
const trailSliceHeader = trailOldHeader + "\tslice"
const trailHeader = trailSliceHeader + "\toperation"

// The broker's rows for Chiperus add each row's own request ID, which this CLI never writes.
const trailRequestHeader = trailHeader + "\trequest"
const trailUsage = `usage: trail.ts append <file> --phase P --decision D --why W --evidence E --result R [--slice S] [--operation O]
       trail.ts show <file> [--json]`

var trailEscape = strings.NewReplacer(`\`, `\\`, "\t", `\t`, "\n", `\n`, "\r", `\r`)
var trailUnescape = strings.NewReplacer(`\\`, `\`, `\t`, "\t", `\n`, "\n", `\r`, "\r")
var trailZone = regexp.MustCompile(`(?:[+-][0-9]{2}:[0-9]{2}|Z)$`)

type trailRow struct {
	TS        *string `json:"ts,omitempty"`
	Phase     *string `json:"phase,omitempty"`
	Decision  *string `json:"decision,omitempty"`
	Why       *string `json:"why,omitempty"`
	Evidence  *string `json:"evidence,omitempty"`
	Result    *string `json:"result,omitempty"`
	Slice     *string `json:"slice,omitempty"`
	Operation *string `json:"operation,omitempty"`
	Request   *string `json:"request,omitempty"`
}

func runTrail(args []string) int {
	cmd, file, fields, json, err := trailArgs(args)
	if err != nil {
		fmt.Fprintf(os.Stderr, "%s\ntrail.ts: error: %s\n", trailUsage, err)
		return 2
	}
	if cmd == "append" {
		var release func()
		abs, _ := filepath.Abs(file)
		release, err = oldSourceWriter(filepath.Dir(abs), "trail append", trailRowsReplacement)
		if r, ok := err.(refusal); ok {
			fmt.Fprintf(os.Stderr, "%s: %s\n  fix: %s\n", r.Code, r.Message, r.Fix)
			return 3
		}
		if err == nil {
			err = trailAppend(file, fields)
			release()
		}
	} else {
		var valid bool
		valid, err = trailShow(file, json)
		if err == nil && !valid {
			return 1
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

func trailArgs(args []string) (cmd, file string, fields [8]string, json bool, err error) {
	if len(args) == 0 || args[0] == "" {
		err = errors.New("say append or show")
		return
	}
	cmd, args = args[0], args[1:]
	if cmd != "append" && cmd != "show" {
		err = fmt.Errorf("no command %s", cmd)
		return
	}
	var seen [8]bool
	var positionals []string
	literal := false
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if literal || !strings.HasPrefix(arg, "-") || arg == "-" {
			positionals = append(positionals, arg)
			continue
		}
		if arg == "--" {
			literal = true
			continue
		}
		if !strings.HasPrefix(arg, "--") {
			short, _ := utf8.DecodeRuneInString(arg[1:])
			err = trailUnknownOption("-" + string(short))
			return
		}
		name, value, inline := strings.Cut(arg[2:], "=")
		if cmd == "show" && name == "json" {
			if inline {
				err = errors.New("Option '--json' does not take an argument")
				return
			}
			json = true
			continue
		}
		index := 0
		if cmd == "append" {
			for j, field := range trailFields[1:] {
				if field == name {
					index = j + 1
					break
				}
			}
		}
		if index == 0 {
			err = trailUnknownOption("--" + name)
			return
		}
		if !inline {
			i++
			if i == len(args) {
				err = fmt.Errorf("Option '--%s <value>' argument missing", name)
				return
			}
			value = args[i]
			if strings.HasPrefix(value, "-") && value != "-" {
				err = fmt.Errorf("Option '--%s' argument is ambiguous.\nDid you forget to specify the option argument for '--%s'?\nTo specify an option argument starting with a dash use '--%s=-XYZ'.", name, name, name)
				return
			}
		}
		fields[index], seen[index] = value, true
	}
	if len(positionals) != 1 {
		err = errors.New("name one trail file")
		return
	}
	file = positionals[0]
	if cmd == "append" {
		var missing []string
		for i := 1; i < len(trailFields)-2; i++ {
			if !seen[i] {
				missing = append(missing, "--"+trailFields[i])
			}
		}
		if len(missing) != 0 {
			err = fmt.Errorf("the following arguments are required: %s", strings.Join(missing, ", "))
		}
	}
	return
}

func trailUnknownOption(name string) error {
	quoted, _ := formalTrailJSON(name, "")
	return fmt.Errorf("Unknown option '%s'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- %s", name, quoted[:len(quoted)-1])
}

func trailAppend(file string, fields [8]string) error {
	fields[0] = time.Now().UTC().Format("2006-01-02T15:04:05+00:00")
	cells := fields[:]
	if fields[7] == "" {
		cells = fields[:7]
	}
	var row strings.Builder
	for i, field := range cells {
		if i != 0 {
			row.WriteByte('\t')
		}
		trailEscape.WriteString(&row, field)
	}
	row.WriteByte('\n')
	if err := os.MkdirAll(filepath.Dir(file), 0777); err != nil {
		return err
	}
	if _, err := os.Stat(file); errors.Is(err, os.ErrNotExist) {
		// Publish a complete header before any writer can open the file for append.
		tmp, err := formalTrailTemp(file, []byte(trailHeader+"\n"))
		if err != nil {
			return err
		}
		defer os.Remove(tmp)
		if err := os.Link(tmp, file); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
	} else if err != nil {
		return err
	}
	f, err := os.OpenFile(file, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0666)
	if err != nil {
		return err
	}
	_, err = f.WriteString(row.String())
	return errors.Join(err, f.Close())
}

func trailShow(file string, json bool) (bool, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		return false, err
	}
	text := strings.ToValidUTF8(string(data), "\uFFFD")
	header, rest, _ := strings.Cut(text, "\n")
	if header != trailRequestHeader && header != trailHeader && header != trailSliceHeader && header != trailOldHeader {
		fmt.Fprintf(os.Stderr, "trail: %s has no trail header\n", file)
		return false, nil
	}
	valid := true
	rows := []trailRow{}
	lineNo := 1
	for line := range strings.SplitSeq(rest, "\n") {
		lineNo++
		if line == "" {
			continue
		}
		ts, _, _ := strings.Cut(line, "\t")
		if !trailZone.MatchString(ts) {
			fmt.Fprintf(os.Stderr, "trail: %s line %d has time %s with no time zone; write it in UTC, as +00:00\n", file, lineNo, ts)
			valid = false
			continue
		}
		if json && valid {
			var row trailRow
			fields := [...]**string{&row.TS, &row.Phase, &row.Decision, &row.Why, &row.Evidence, &row.Result, &row.Slice, &row.Operation, &row.Request}
			for i, field := range strings.SplitN(line, "\t", len(fields)+1) {
				if i == len(fields) {
					break
				}
				value := trailUnescape.Replace(field)
				*fields[i] = &value
			}
			rows = append(rows, row)
		}
	}
	if !valid {
		return false, nil
	}
	if json {
		return true, formalTrailWriteJSON(rows)
	}
	_, err = os.Stdout.WriteString(text)
	return true, err
}
