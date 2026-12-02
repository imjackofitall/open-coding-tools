package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"time"

	"dashboard-measure/readers"
)

const usage = `usage: dashboard-measure --replay CAPTURE [--out FILE] [--timings]
       dashboard-measure first-look CAPTURE
       dashboard-measure cold-read CAPTURE`

func encode(w io.Writer, value any) error {
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	return enc.Encode(value)
}

func load(path string) ([]byte, error) {
	if path == "-" {
		return io.ReadAll(os.Stdin)
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("ENOENT: %w", err)
	}
	return data, err
}

func measure(args []string) (int, error) {
	flags := flag.NewFlagSet("measure", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	replay := flags.String("replay", "", "saved capture")
	out := flags.String("out", "", "report file")
	timings := flags.Bool("timings", false, "print report duration")
	if err := flags.Parse(args); err != nil {
		return 1, err
	}
	if *replay == "" || flags.NArg() != 0 {
		return 1, errors.New("--replay is required; " + usage)
	}
	data, err := load(*replay)
	if err != nil {
		return 1, err
	}
	var input record
	if err := json.Unmarshal(data, &input); err != nil {
		return 1, err
	}
	started := time.Now()
	report, unchanged, err := buildReport(input)
	if err != nil {
		return 1, err
	}
	var buf bytes.Buffer
	if err := encode(&buf, report); err != nil {
		return 1, err
	}
	if *timings {
		fmt.Fprintf(os.Stderr, "{\"reportMs\":%g}\n", float64(time.Since(started))/float64(time.Millisecond))
	}
	if *out != "" {
		err = os.WriteFile(*out, buf.Bytes(), 0666)
	} else {
		_, err = os.Stdout.Write(buf.Bytes())
	}
	if err != nil || !unchanged {
		return 1, err
	}
	return 0, nil
}

func run(args []string) (string, int, error) {
	if len(args) == 1 && args[0] == "--help" {
		fmt.Println(usage)
		return "", 0, nil
	}
	if len(args) == 0 || (args[0] != "first-look" && args[0] != "cold-read") {
		status, err := measure(args)
		return "measure", status, err
	}
	mode := args[0]
	failure := 1
	if mode == "first-look" {
		failure = 2
	}
	if len(args) != 2 {
		return mode, failure, errors.New(usage)
	}
	data, err := load(args[1])
	if err == nil {
		var report any
		if mode == "first-look" {
			report, err = readers.FirstLook(data)
		} else {
			report, err = readers.ColdRead(data)
		}
		if err == nil {
			err = encode(os.Stdout, report)
		}
	}
	if err != nil {
		return mode, failure, err
	}
	return mode, 0, nil
}

func main() {
	mode, status, err := run(os.Args[1:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "%s: %s\n", mode, err)
	}
	os.Exit(status)
}
