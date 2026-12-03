package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

const formalResults = ".scratch/formal/results.json"
const formalLimit = 120 * time.Second

// JavaScript's \s includes Unicode spaces and the byte-order mark.
const formalSpace = `[\s\v\p{Zs}\x{FEFF}\x{2028}\x{2029}]`

var formalLaw = regexp.MustCompile(`(?:^|[\r\n\x{2028}\x{2029}])law` + formalSpace + `+([\w.]+)` + formalSpace + `*:`)
var formalVerdict = regexp.MustCompile(`(?:^|[\r\n\x{2028}\x{2029}])ALL PROOFS CHECK(?:$|[\r\n\x{2028}\x{2029}])`)

type formalFile struct {
	File   string   `json:"file"`
	Laws   []string `json:"laws"`
	Result string   `json:"result"`
}

type formalData struct {
	Results string       `json:"results"`
	Files   []formalFile `json:"files"`
}

func runFormal(args []string) int {
	root := "."
	if len(args) >= 2 && args[0] == "--root" {
		root, args = args[1], args[2:]
	}
	var rest []string
	json := false
	for _, arg := range args {
		if arg == "--json" {
			json = true
		} else {
			rest = append(rest, arg)
		}
	}
	if len(rest) != 1 || rest[0] != "check" {
		fmt.Fprintln(os.Stderr, "usage: jstack formal [--root DIR] check [--json]")
		return 2
	}
	root, err := filepath.Abs(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	sources := []source{{Source: root, ReadAt: formalNow()}}
	var data *formalData
	var problems []problem
	code := 0
	bend := formalFindBend()
	if bend == "" {
		code = 2
		problems = append(problems, problem{Code: "no-bend", Message: "Bend is not installed, so no law can be proved. A human installs it once, then runs the check again.", Fix: "curl -fsSL https://bend-lang.com/install.sh | sh"})
	} else {
		data, problems, sources, err = formalCheck(root, bend, sources)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		if len(problems) != 0 {
			code = 1
		}
	}
	if json {
		if err := formalTrailWriteJSON(respond("formal check", code, data, problems, sources)); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		return code
	}
	if data != nil {
		for _, f := range data.Files {
			noun := "laws"
			if len(f.Laws) == 1 {
				noun = "law"
			}
			fmt.Printf("%-6s  %s  (%d %s)\n", f.Result, f.File, len(f.Laws), noun)
		}
		if len(data.Files) == 0 {
			fmt.Println("no Bend file states a law")
		}
	}
	for _, p := range problems {
		fmt.Fprintf(os.Stderr, "%s: %s\n  fix: %s\n", p.Code, p.Message, p.Fix)
	}
	return code
}

func formalNow() string { return time.Now().UTC().Format("2006-01-02T15:04:05+00:00") }

func formalFindBend() string {
	executable := func(path string) bool {
		if syscall.Access(path, 1) != nil {
			return false
		}
		info, err := os.Stat(path)
		return err == nil && info.Mode().IsRegular()
	}
	if bend := os.Getenv("BEND"); bend != "" {
		if executable(bend) {
			return bend
		}
		return ""
	}
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		if dir != "" {
			if path := filepath.Join(dir, "bend"); executable(path) {
				return path
			}
		}
	}
	if home, err := os.UserHomeDir(); err == nil {
		if path := filepath.Join(home, ".bend/bin/bend"); executable(path) {
			return path
		}
	}
	return ""
}

func formalCollect(root string) ([]formalFile, error) {
	files := []formalFile{}
	var walk func(string) error
	walk = func(dir string) error {
		entries, err := os.ReadDir(filepath.Join(root, dir))
		if err != nil {
			return err
		}
		slices.SortFunc(entries, func(a, b os.DirEntry) int { return formalNameOrder(a.Name(), b.Name()) })
		for _, entry := range entries {
			name := entry.Name()
			rel := filepath.Join(dir, name)
			if entry.IsDir() {
				switch name {
				case "node_modules", "build", "dist", "target", "vendor", "archive", "__pycache__", "coverage", "Pods", "DerivedData":
					continue
				}
				if strings.HasPrefix(name, ".") && name != ".plans" {
					continue
				}
				if err := walk(rel); err != nil {
					return err
				}
				continue
			}
			if !entry.Type().IsRegular() || !strings.HasSuffix(name, ".bend") {
				continue
			}
			text, err := os.ReadFile(filepath.Join(root, rel))
			if err != nil {
				return err
			}
			matches := formalLaw.FindAllSubmatchIndex(text, -1)
			if len(matches) == 0 {
				continue
			}
			laws := make([]string, 0, len(matches))
			for _, m := range matches {
				laws = append(laws, string(text[m[2]:m[3]]))
			}
			files = append(files, formalFile{File: filepath.ToSlash(rel), Laws: laws})
		}
		return nil
	}
	err := walk("")
	return files, err
}

// JavaScript compares UTF-16 code units: supplementary characters precede BMP characters above the surrogates.
func formalNameOrder(a, b string) int {
	for a != "" && b != "" {
		x, nx := utf8.DecodeRuneInString(a)
		y, ny := utf8.DecodeRuneInString(b)
		if x != y {
			if (x > 0xffff) != (y > 0xffff) {
				if x > 0xffff {
					x = 0xd800
				} else {
					y = 0xd800
				}
			}
			return int(x - y)
		}
		a, b = a[nx:], b[ny:]
	}
	return len(a) - len(b)
}

type formalOutput struct {
	buffer   bytes.Buffer
	overflow bool
	stop     context.CancelFunc
}

func (b *formalOutput) Write(p []byte) (int, error) {
	const limit = 16 * 1024 * 1024
	if len(p) > limit-b.buffer.Len() {
		b.overflow = true
		b.stop()
		n, _ := b.buffer.Write(p[:limit-b.buffer.Len()])
		return n, errors.New("Bend output exceeds limit")
	}
	return b.buffer.Write(p)
}

func formalProve(root, bend, file string) (bool, string) {
	ctx, stop := context.WithTimeout(context.Background(), formalLimit)
	defer stop()
	stdout, stderr := formalOutput{stop: stop}, formalOutput{stop: stop}
	cmd := exec.CommandContext(ctx, bend, file, "--verdict")
	cmd.Dir, cmd.Stdout, cmd.Stderr = root, &stdout, &stderr
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = time.Second
	err := cmd.Run()
	if stdout.overflow || stderr.overflow {
		return false, fmt.Sprintf("spawnSync %s ENOBUFS", bend)
	}
	if ctx.Err() == context.DeadlineExceeded {
		return false, "took over 120 s"
	}
	if err == nil && formalVerdict.Match(stdout.buffer.Bytes()) {
		return true, ""
	}
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		code := ""
		switch {
		case errors.Is(err, os.ErrNotExist), errors.Is(err, exec.ErrNotFound):
			code = "ENOENT"
		case errors.Is(err, os.ErrPermission):
			code = "EACCES"
		case errors.Is(err, syscall.ENOEXEC):
			code = "ENOEXEC"
		}
		if code != "" {
			return false, fmt.Sprintf("spawnSync %s %s", bend, code)
		}
		return false, err.Error()
	}
	return false, strings.Trim(strings.ToValidUTF8(stdout.buffer.String(), "\uFFFD")+strings.ToValidUTF8(stderr.buffer.String(), "\uFFFD"), "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff")
}

func formalCheck(root, bend string, sources []source) (*formalData, []problem, []source, error) {
	files, err := formalCollect(root)
	if err != nil {
		return nil, nil, nil, err
	}
	var problems []problem
	var results bytes.Buffer
	results.WriteByte('{')
	seen := make(map[string]bool)
	for i := range files {
		f := &files[i]
		ok, output := formalProve(root, bend, f.File)
		f.Result = "proved"
		if !ok {
			f.Result = "failed"
			lines := strings.SplitN(output, "\n", 9)
			problems = append(problems, problem{Code: "proof-failed", Message: fmt.Sprintf("%s does not check, so its laws (%s) are failed: %s", f.File, strings.Join(f.Laws, ", "), strings.Join(lines[:min(8, len(lines))], "\n")), Fix: shellQuote(bend) + " " + shellQuote(f.File) + " --verdict"})
		}
		for _, law := range f.Laws {
			key := f.File + "!" + law
			if seen[key] {
				continue
			}
			seen[key] = true
			if results.Len() > 1 {
				results.WriteByte(',')
			}
			quoted, err := formalTrailJSON(key, "")
			if err != nil {
				return nil, nil, nil, err
			}
			fmt.Fprintf(&results, "\n %s: %q", bytes.TrimSuffix(quoted, []byte{'\n'}), f.Result)
		}
	}
	sources = append(sources, source{Source: bend, ReadAt: formalNow()})
	if results.Len() > 1 {
		results.WriteByte('\n')
	}
	results.WriteString("}\n")
	path := filepath.Join(root, formalResults)
	if err := os.MkdirAll(filepath.Dir(path), 0777); err != nil {
		return nil, nil, nil, err
	}
	tmp, err := formalTrailTemp(path, results.Bytes())
	if err != nil {
		return nil, nil, nil, err
	}
	defer os.Remove(tmp)
	if err := os.Rename(tmp, path); err != nil {
		return nil, nil, nil, err
	}
	return &formalData{Results: formalResults, Files: files}, problems, sources, nil
}

// Open at 0666 so the caller's umask applies to the file installed by rename or link.
func formalTrailTemp(path string, content []byte) (string, error) {
	var entropy [16]byte
	if _, err := rand.Read(entropy[:]); err != nil {
		return "", err
	}
	tmp := path + "." + hex.EncodeToString(entropy[:]) + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0666)
	if err != nil {
		return "", err
	}
	_, err = f.Write(content)
	if err = errors.Join(err, f.Close()); err != nil {
		os.Remove(tmp)
		return "", err
	}
	return tmp, nil
}

func formalTrailWriteJSON(value any) error {
	data, err := formalTrailJSON(value, "  ")
	if err != nil {
		return err
	}
	_, err = os.Stdout.Write(data)
	return err
}

// Go protects script embeddings by escaping two characters JSON.stringify writes literally.
func formalTrailJSON(value any, indent string) ([]byte, error) {
	data, err := jsonBytes(value, indent)
	if !bytes.Contains(data, []byte(`\u202`)) {
		return data, err
	}
	out := data[:0]
	for i := 0; i < len(data); {
		if data[i] == '\\' && i+1 < len(data) {
			if len(data)-i >= 6 && string(data[i+1:i+5]) == "u202" && (data[i+5] == '8' || data[i+5] == '9') {
				out = append(out, 0xe2, 0x80, 0xa8+(data[i+5]-'8'))
				i += 6
				continue
			}
			out = append(out, data[i], data[i+1])
			i += 2
			continue
		}
		out = append(out, data[i])
		i++
	}
	return out, err
}
